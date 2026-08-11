/**
 * Public booking data access — SERVER-ONLY (service-role).
 *
 * Powers the public /book/<slug> page and its API routes. An anonymous visitor
 * never talks to Supabase directly: these functions run on the server with the
 * service-role client, so no anonymous RLS is opened. Everything is still
 * scoped to the resolved business, and the DB's own no-overlap constraint makes
 * double-booking impossible even under a race.
 */
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { rowToBusiness } from "@/lib/data/business";
import { rowToService } from "@/lib/data/services";
import { rowToSettings } from "@/lib/data/settings";
import { rowToAppointment, isClashError } from "@/lib/data/appointments";
import { rowToTimeOff, type TimeOffRow } from "@/lib/data/time-off";
import { computeQuote, DEFAULT_SETTINGS, resolveServiceDeposit, isBookableAlone } from "@/lib/pricing";
import { findClash, SLOT_STEP_MIN } from "@/lib/schedule";
import {
  isWeekdayClosed,
  publicBlockingTimeOff,
  slotHitsTimeOff,
  bookingWindowLastDate,
  todayDateUTC,
  isDateBeyondWindow,
} from "@/lib/availability";
import { sendEmail } from "@/lib/email/send";
import { bookingConfirmationEmail, newBookingGroomerEmail } from "@/lib/email/templates";

// Canonical site URL for links in emails. Uses NEXT_PUBLIC_SITE_URL when set
// (e.g. the custom domain), else the Vercel default — matching the reminders route.
const SITE_URL = (process.env.NEXT_PUBLIC_SITE_URL || "https://groomos.vercel.app").replace(/\/$/, "");
import { getStripe, isStripeServerConfigured } from "@/lib/stripe/server";
import { depositModeFor, hasPublishableKey, type DepositMode } from "@/lib/stripe/connect";
import type { Appointment, Business, CoatCondition, DogSize, Service, Settings, TimeOff } from "@/lib/types";

// The public page's slot math is anchored to UTC wall-clock: the server
// generates "HH:MM" candidates as instants ending in `Z`, and the client sends
// the chosen slot back the same way. This keeps availability and booking
// perfectly consistent and clash-safe. (Displaying times in the business's real
// timezone, e.g. Europe/London during BST, is a follow-up.)
function utcSlotInstant(dateStr: string, minutesFromMidnight: number): string {
  const hh = String(Math.floor(minutesFromMidnight / 60)).padStart(2, "0");
  const mm = String(minutesFromMidnight % 60).padStart(2, "0");
  return `${dateStr}T${hh}:${mm}:00.000Z`;
}

/** Client-safe deposit configuration for one business's booking page. */
export interface DepositConfig {
  /** Business-default mode: 'charge' · 'recorded' · 'off'. The client recomputes
   *  the *effective* mode per service (a per-service amount can still be charged
   *  even when the business default is £0). */
  mode: DepositMode;
  /** Business-default deposit amount in GBP (0 when off). */
  amount: number;
  /** Whether card charging is possible at all (Stripe connected + configured),
   *  independent of the amount — the client needs this to charge per-service deposits. */
  canCharge: boolean;
  /** Connected account id — present whenever charging is possible (client inits Stripe with it). */
  connectedAccountId?: string;
  /** Publishable key — present whenever charging is possible (client mounts the card element). */
  publishableKey?: string;
}

/** Everything the public booking page needs to render for one business. */
export interface BookingPageData {
  business: Business;
  services: Service[];
  settings: Settings;
  deposit: DepositConfig;
}

/** Resolve how a business handles deposits, from its settings + connected account. */
function resolveDeposit(
  settings: Settings,
  biz: { stripe_connect_account_id?: string | null; stripe_connect_charges_enabled?: boolean | null },
): DepositConfig {
  const canCharge =
    Boolean(biz.stripe_connect_charges_enabled) &&
    Boolean(biz.stripe_connect_account_id) &&
    isStripeServerConfigured() &&
    hasPublishableKey();
  const amount = settings.depositEnabled ? settings.depositAmount : 0;
  const mode = depositModeFor({
    depositEnabled: settings.depositEnabled,
    depositAmount: settings.depositAmount,
    chargesEnabled: Boolean(biz.stripe_connect_charges_enabled),
    stripeConfigured: isStripeServerConfigured() && hasPublishableKey(),
  });
  // Send the connect details whenever charging is POSSIBLE (not only when the
  // business default is chargeable), so the client can card-charge a per-service
  // deposit even where the business-wide default is £0/off.
  return {
    mode,
    amount,
    canCharge,
    connectedAccountId: canCharge ? biz.stripe_connect_account_id ?? undefined : undefined,
    publishableKey: canCharge ? process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY : undefined,
  };
}

/** Resolve a business + its active services + settings from a slug. */
export async function resolveBookingPage(slug: string): Promise<BookingPageData | null> {
  const clean = slug.trim().toLowerCase();
  if (!clean) return null;
  const admin = createSupabaseAdminClient();

  const { data: biz, error: bizErr } = await admin
    .from("businesses")
    .select("*")
    .eq("slug", clean)
    .maybeSingle();
  if (bizErr) throw bizErr;
  if (!biz) return null;

  const business = rowToBusiness(biz as never);
  business.slug = (biz as { slug?: string }).slug ?? clean;

  const [{ data: svcs }, { data: setting }] = await Promise.all([
    admin
      .from("services")
      .select("*")
      .eq("business_id", business.id)
      .eq("active", true)
      .order("created_at", { ascending: true }),
    admin.from("settings").select("*").eq("business_id", business.id).maybeSingle(),
  ]);

  const settings = setting ? rowToSettings(setting as never) : defaultishSettings();
  return {
    business,
    services: ((svcs as unknown[]) ?? []).map((r) => rowToService(r as never)),
    settings,
    deposit: resolveDeposit(settings, biz as never),
  };
}

/** Everything needed to compute availability for any day of one business. */
interface AvailabilityCtx {
  openMin: number;
  closeMin: number;
  closedWeekdays: number[];
  settings: Settings;
  appointments: Appointment[];
  blocks: TimeOff[];
  /** The advance-booking window bounds (inclusive), from the business setting. */
  windowLastDate: string;
  todayStr: string;
  nowMs: number;
}

/** Load the shared availability context for a slug once (null = no such business). */
async function loadAvailabilityCtx(slug: string): Promise<AvailabilityCtx | null> {
  const admin = createSupabaseAdminClient();
  const { data: biz, error } = await admin
    .from("businesses")
    .select("id, open_hour, close_hour, closed_weekdays")
    .eq("slug", slug.trim().toLowerCase())
    .maybeSingle();
  if (error) throw error;
  if (!biz) return null;
  const businessId = (biz as { id: string }).id;

  const [{ data: setting }, { data: appts }, { data: offRows }, { count: groomerCount }] =
    await Promise.all([
      admin.from("settings").select("*").eq("business_id", businessId).maybeSingle(),
      admin.from("appointments").select("*").eq("business_id", businessId).neq("status", "cancelled"),
      admin.from("time_off").select("*").eq("business_id", businessId),
      admin.from("groomers").select("id", { count: "exact", head: true }).eq("business_id", businessId),
    ]);

  const settings = setting ? rowToSettings(setting as never) : defaultishSettings();
  const nowMs = Date.now();
  return {
    openMin: (biz as { open_hour: number }).open_hour * 60,
    closeMin: (biz as { close_hour: number }).close_hour * 60,
    closedWeekdays: (biz as { closed_weekdays?: number[] | null }).closed_weekdays ?? [],
    settings,
    appointments: ((appts as unknown[]) ?? []).map((r) => rowToAppointment(r as never)),
    blocks: publicBlockingTimeOff(((offRows as TimeOffRow[] | null) ?? []).map(rowToTimeOff), groomerCount ?? 0),
    windowLastDate: bookingWindowLastDate(settings.bookingWindowMonths, nowMs),
    todayStr: todayDateUTC(nowMs),
    nowMs,
  };
}

/**
 * Free start times ("HH:MM") for a groom of `durationMin` on ONE day — applying
 * past times, the advance-booking window, regular closed weekdays, time off and
 * opening hours. The single source of truth for both the per-day slots and the
 * per-month calendar, so they can never disagree.
 */
function freeSlotsForDay(ctx: AvailabilityCtx, dateStr: string, durationMin: number): string[] {
  if (durationMin <= 0) return [];
  if (dateStr < ctx.todayStr || dateStr > ctx.windowLastDate) return []; // past / beyond window
  if (isWeekdayClosed(dateStr, ctx.closedWeekdays)) return [];
  const out: string[] = [];
  for (let m = ctx.openMin; m + durationMin <= ctx.closeMin; m += SLOT_STEP_MIN) {
    const startIso = utcSlotInstant(dateStr, m);
    const startMs = new Date(startIso).getTime();
    if (startMs <= ctx.nowMs) continue; // never offer a past slot
    if (findClash(ctx.appointments, ctx.settings, startIso, durationMin)) continue;
    if (slotHitsTimeOff(startMs, startMs + durationMin * 60_000, ctx.blocks)) continue;
    out.push(startIso.slice(11, 16)); // "HH:MM"
  }
  return out;
}

/** Free start times ("HH:MM") on a given YYYY-MM-DD for a groom of `durationMin`.
 *  null = no such business. Respects the business's advance-booking window. */
export async function publicAvailableSlots(
  slug: string,
  dateStr: string,
  durationMin: number,
): Promise<string[] | null> {
  if (durationMin <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return [];
  const ctx = await loadAvailabilityCtx(slug);
  if (!ctx) return null;
  return freeSlotsForDay(ctx, dateStr, durationMin);
}

/** Per-day bookability for a whole calendar month — powers the public calendar. */
export interface MonthAvailability {
  /** Today (UTC) and the last bookable date — the calendar's navigation bounds. */
  today: string;
  windowLastDate: string;
  /** dateStr -> has at least one free slot (only the days of the requested month). */
  bookable: Record<string, boolean>;
}

export async function publicMonthAvailability(
  slug: string,
  monthStr: string, // YYYY-MM
  durationMin: number,
): Promise<MonthAvailability | null> {
  if (durationMin <= 0 || !/^\d{4}-\d{2}$/.test(monthStr)) return null;
  const ctx = await loadAvailabilityCtx(slug);
  if (!ctx) return null;

  const [y, mo] = monthStr.split("-").map(Number); // mo is 1-based
  const daysInMonth = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const bookable: Record<string, boolean> = {};
  for (let day = 1; day <= daysInMonth; day++) {
    const dateStr = `${monthStr}-${String(day).padStart(2, "0")}`;
    bookable[dateStr] = freeSlotsForDay(ctx, dateStr, durationMin).length > 0;
  }
  return { today: ctx.todayStr, windowLastDate: ctx.windowLastDate, bookable };
}

export interface PublicBookingInput {
  slug: string;
  serviceId: string;
  startISO: string;
  size: DogSize;
  coat: CoatCondition;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  petName: string;
  breed: string;
  /** Stripe PaymentIntent id for a card-charged deposit (charge mode only). */
  paymentIntentId?: string;
  /** Labels of the declarations the client ticked (re-validated server-side). */
  declarations?: string[];
  /** Client's typed full name as their T&Cs e-signature (when terms exist). */
  termsSignedName?: string;
  /** Selected matting-scale level id (when the matting scale is enabled). */
  mattingLevelId?: string;
  /** Selected temperament-scale level id (when the temperament scale is enabled). */
  temperamentLevelId?: string;
  /** Selected add-on service ids (re-priced + snapshotted server-side). */
  addonIds?: string[];
}

export type CreateBookingResult =
  | { ok: true; appointmentId: string; depositDue: number; depositPaid: boolean; when: string }
  | {
      ok: false;
      error: "not_found" | "invalid_service" | "slot_taken" | "invalid_input" | "payment_required" | "unavailable";
      message: string;
    };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Create a booking (client + pet + pending appointment) for a slug. */
export async function createPublicBooking(input: PublicBookingInput): Promise<CreateBookingResult> {
  // ── Validate the visitor's input up front ────────────────────────────────
  const firstName = input.firstName?.trim() ?? "";
  const lastName = input.lastName?.trim() ?? "";
  const email = input.email?.trim() ?? "";
  const phone = input.phone?.trim() ?? "";
  const petName = input.petName?.trim() ?? "";
  const breed = input.breed?.trim() || "Unknown";
  const start = new Date(input.startISO);
  // The public form collects a single "name" field, so only a first name is
  // guaranteed; last name may be blank. Everything else stays required.
  if (
    !firstName || !petName || !phone ||
    !EMAIL_RE.test(email) ||
    Number.isNaN(start.getTime())
  ) {
    return { ok: false, error: "invalid_input", message: "Please check the form and try again." };
  }
  if (start.getTime() <= Date.now()) {
    return { ok: false, error: "invalid_input", message: "Please choose a time in the future." };
  }

  const admin = createSupabaseAdminClient();

  // ── Resolve the business ─────────────────────────────────────────────────
  const { data: biz, error: bizErr } = await admin
    .from("businesses")
    .select(
      "id, name, logo_url, open_hour, close_hour, closed_weekdays, address_line, city, postcode, stripe_connect_account_id, stripe_connect_charges_enabled",
    )
    .eq("slug", input.slug.trim().toLowerCase())
    .maybeSingle();
  if (bizErr) throw bizErr;
  if (!biz) return { ok: false, error: "not_found", message: "This booking page doesn't exist." };
  const businessId = (biz as { id: string }).id;
  const connectedAccountId =
    (biz as { stripe_connect_account_id?: string | null }).stripe_connect_account_id ?? undefined;

  // ── The service must belong to this business and be active ───────────────
  const { data: svc, error: svcErr } = await admin
    .from("services")
    .select("*")
    .eq("id", input.serviceId)
    .eq("business_id", businessId)
    .eq("active", true)
    .maybeSingle();
  if (svcErr) throw svcErr;
  if (!svc) return { ok: false, error: "invalid_service", message: "That service isn't available." };
  const service = rowToService(svc as never);
  // The main service must be one that can be booked on its own (a plain add-on
  // can only be an extra) — re-checked here so a crafted request can't bypass it.
  if (!isBookableAlone(service)) {
    return { ok: false, error: "invalid_service", message: "That service can't be booked on its own." };
  }

  const { data: setting } = await admin
    .from("settings").select("*").eq("business_id", businessId).maybeSingle();
  const settings = setting ? rowToSettings(setting as never) : defaultishSettings();

  // Price + duration (matting/size surcharges baked in) from the same meter the
  // staff console uses.
  const quote = computeQuote(service, input.size, input.coat, settings, petName);

  // ── Add-ons: only this business's active add-on services count. Re-priced
  //    here (never trusting the client) and snapshotted onto the appointment so
  //    later edits to the add-on don't rewrite a booked price. Their price and
  //    extra time fold into the appointment total + the slot's duration. ──────
  const addonIds = Array.from(
    new Set((input.addonIds ?? []).filter((id) => typeof id === "string" && id && id !== service.id)),
  );
  let addonsSnapshot: { name: string; price: number }[] | null = null;
  let addonsTotal = 0;
  let addonsMinutes = 0;
  if (addonIds.length > 0) {
    const { data: addonRows, error: addonErr } = await admin
      .from("services")
      .select("*")
      .eq("business_id", businessId)
      .eq("active", true)
      .eq("is_addon", true)
      .in("id", addonIds);
    if (addonErr) throw addonErr;
    const addons = ((addonRows as unknown[]) ?? []).map((r) => rowToService(r as never));
    if (addons.length !== addonIds.length) {
      return { ok: false, error: "invalid_service", message: "One of the extras isn't available." };
    }
    addonsSnapshot = addons.map((a) => ({ name: a.name, price: a.priceGBP }));
    addonsTotal = addons.reduce((sum, a) => sum + a.priceGBP, 0);
    addonsMinutes = addons.reduce((sum, a) => sum + a.durationMin, 0);
  }
  const totalPriceGBP = quote.totalPriceGBP + addonsTotal;
  const totalDurationMin = quote.totalDurationMin + addonsMinutes;

  // The whole groom must fit inside opening hours (UTC wall-clock, matching how
  // availability is generated above).
  const openMin = (biz as { open_hour: number }).open_hour * 60;
  const closeMin = (biz as { close_hour: number }).close_hour * 60;
  const startMin = start.getUTCHours() * 60 + start.getUTCMinutes();
  if (startMin < openMin || startMin + totalDurationMin > closeMin) {
    return { ok: false, error: "invalid_input", message: "That time is outside opening hours." };
  }

  // ── Time off / regular closed days — the server-authoritative guard ────────
  // Runs BEFORE any deposit is charged, so a blocked slot never takes money. A
  // crafted request that skips the availability UI is rejected here too.
  {
    const dateStr = start.toISOString().slice(0, 10); // UTC date, matching the slots
    // Advance-booking window (from the business setting — never a hardcoded cap).
    if (isDateBeyondWindow(dateStr, settings.bookingWindowMonths)) {
      return {
        ok: false,
        error: "unavailable",
        message: "That date is further ahead than this business is taking bookings.",
      };
    }
    const closedWeekdays = (biz as { closed_weekdays?: number[] | null }).closed_weekdays ?? [];
    const [{ data: offRows }, { count: groomerCount }] = await Promise.all([
      admin.from("time_off").select("*").eq("business_id", businessId),
      admin.from("groomers").select("id", { count: "exact", head: true }).eq("business_id", businessId),
    ]);
    const blocks = publicBlockingTimeOff(
      ((offRows as TimeOffRow[] | null) ?? []).map(rowToTimeOff),
      groomerCount ?? 0,
    );
    const startMs = start.getTime();
    if (
      isWeekdayClosed(dateStr, closedWeekdays) ||
      slotHitsTimeOff(startMs, startMs + totalDurationMin * 60_000, blocks)
    ) {
      return {
        ok: false,
        error: "unavailable",
        message: "Sorry, the groomer isn't available then — please pick another time.",
      };
    }
  }

  // ── Declarations + T&Cs: every enabled declaration must be agreed, and if the
  //    groomer has terms, the client must have signed. Re-checked here so a
  //    crafted request can't skip what the booking page enforces. ────────────
  const enabledDeclarations = (settings.declarations ?? []).filter((d) => d.enabled && d.label.trim());
  const agreedSet = new Set((input.declarations ?? []).map((l) => l.trim()));
  const allDeclared = enabledDeclarations.every((d) => agreedSet.has(d.label.trim()));
  const termsRequired = (settings.termsText ?? "").trim();
  const signedName = input.termsSignedName?.trim() ?? "";
  if (!allDeclared || (termsRequired && !signedName)) {
    return { ok: false, error: "invalid_input", message: "Please complete the required checks before booking." };
  }
  const declarationsSnapshot = enabledDeclarations.length ? enabledDeclarations.map((d) => d.label) : null;
  const acceptedAt = termsRequired || enabledDeclarations.length ? new Date().toISOString() : null;

  // ── Declaration scales (matting + temperament): if a scale is enabled the
  //    client must have picked a level the groomer accepts. The booking page
  //    blocks not-accepted levels; this backstops it and snapshots the label.
  let mattingLevelLabel: string | null = null;
  let temperamentLevelLabel: string | null = null;
  for (const [scale, levelId, set] of [
    [settings.mattingScale, input.mattingLevelId, (v: string) => (mattingLevelLabel = v)],
    [settings.temperamentScale, input.temperamentLevelId, (v: string) => (temperamentLevelLabel = v)],
  ] as const) {
    if (!scale?.enabled) continue;
    const level = scale.levels.find((l) => l.id === levelId);
    if (!level || !level.accepted) {
      return { ok: false, error: "invalid_input", message: "Please complete the required checks before booking." };
    }
    set(level.label);
  }

  // ── Deposit: decide charge vs recorded, and (charge mode) verify the card
  //    was actually taken BEFORE we create any rows. Failed/absent payment in
  //    charge mode = no confirmed booking. ──────────────────────────────────
  // The deposit is per-SERVICE (its own rule, or the business default). Whether
  // it can be card-charged is a business-level capability (Stripe connected).
  const canCharge =
    Boolean((biz as { stripe_connect_charges_enabled?: boolean | null }).stripe_connect_charges_enabled) &&
    Boolean(connectedAccountId) &&
    isStripeServerConfigured() &&
    hasPublishableKey();
  const depositDue = resolveServiceDeposit(service, settings);
  const depositMode: DepositMode = depositDue <= 0 ? "off" : canCharge ? "charge" : "recorded";
  const paymentIntentId = input.paymentIntentId?.trim();

  if (depositMode === "charge") {
    if (!paymentIntentId || !connectedAccountId) {
      return { ok: false, error: "payment_required", message: "Please pay the deposit to confirm your booking." };
    }
    // One PaymentIntent confirms at most one booking (the unique index is the
    // hard guard; this gives a friendly message in the common case).
    const { data: dupe } = await admin
      .from("appointments")
      .select("id")
      .eq("deposit_payment_intent_id", paymentIntentId)
      .limit(1)
      .maybeSingle();
    if (dupe) {
      return { ok: false, error: "invalid_input", message: "This deposit has already been used to book." };
    }
    let intent: { status?: string; currency?: string; amount?: number; amount_received?: number };
    try {
      intent = await getStripe().paymentIntents.retrieve(paymentIntentId, undefined, {
        stripeAccount: connectedAccountId,
      });
    } catch {
      return { ok: false, error: "payment_required", message: "We couldn't verify your deposit — please try again." };
    }
    const expected = Math.round(depositDue * 100);
    const paidAmount = intent.amount_received || intent.amount || 0;
    if (intent.status !== "succeeded" || intent.currency !== "gbp" || paidAmount !== expected) {
      return { ok: false, error: "payment_required", message: "Your deposit payment wasn't completed — please try again." };
    }
  }

  // In charge mode the card is already charged, so ANY failure while writing the
  // booking must give the client their deposit back — never keep money without a
  // confirmed booking.
  const refundDepositIfCharged = async () => {
    if (depositMode === "charge" && paymentIntentId && connectedAccountId) {
      try {
        await getStripe().refunds.create(
          { payment_intent: paymentIntentId },
          { stripeAccount: connectedAccountId },
        );
      } catch (e) {
        console.error("deposit refund failed:", e);
      }
    }
  };

  // ── Reuse-or-create the client ───────────────────────────────────────────
  // Primary match: email (case-insensitive) within this business. Fallback:
  // phone number, compared by digit-tail so "+44 7…" and "07…" count as the
  // same — a returning owner who mistypes or changes their email but keeps the
  // same number is recognised instead of duplicated.
  const { data: existingClient } = await admin
    .from("clients")
    .select("id")
    .eq("business_id", businessId)
    .ilike("email", email)
    .limit(1)
    .maybeSingle();

  let clientId = (existingClient as { id: string } | null)?.id;

  if (!clientId) {
    const key = phoneKey(phone);
    if (key) {
      const { data: candidates } = await admin
        .from("clients")
        .select("id, phone")
        .eq("business_id", businessId)
        .limit(2000);
      clientId = ((candidates as { id: string; phone: string | null }[] | null) ?? []).find(
        (c) => phoneKey(c.phone ?? "") === key,
      )?.id;
    }
  }

  if (!clientId) {
    const { data: created, error } = await admin
      .from("clients")
      .insert({ business_id: businessId, first_name: firstName, last_name: lastName, email, phone })
      .select("id")
      .single();
    if (error) {
      await refundDepositIfCharged();
      throw error;
    }
    clientId = (created as { id: string }).id;
  }

  // ── Reuse-or-create the pet (by name for this client) ────────────────────
  const { data: existingPet } = await admin
    .from("pets")
    .select("id")
    .eq("business_id", businessId)
    .eq("client_id", clientId)
    .ilike("name", petName)
    .limit(1)
    .maybeSingle();

  let petId = (existingPet as { id: string } | null)?.id;
  if (!petId) {
    const { data: created, error } = await admin
      .from("pets")
      .insert({ business_id: businessId, client_id: clientId, name: petName, breed, size: input.size })
      .select("id")
      .single();
    if (error) {
      await refundDepositIfCharged();
      throw error;
    }
    petId = (created as { id: string }).id;
  }

  // ── Create the appointment; the DB no-overlap constraint is the safety net ─
  const { data: appt, error: apptErr } = await admin
    .from("appointments")
    .insert({
      business_id: businessId,
      client_id: clientId,
      pet_id: petId,
      service_id: service.id,
      start_at: start.toISOString(),
      // Manual confirm is the default; a business can opt into auto-confirm.
      status: settings.autoConfirmBookings ? "confirmed" : "pending",
      source: "online",
      notes: "",
      price_gbp: totalPriceGBP,
      coat_condition: input.coat,
      duration_min: totalDurationMin,
      addons: addonsSnapshot,
      // Snapshot the exact per-service deposit (0 = this service takes none), so
      // the staff console + any pay link later use the true amount.
      deposit: depositDue,
      deposit_status: depositMode === "charge" ? "paid" : depositMode === "recorded" ? "recorded" : "none",
      deposit_payment_intent_id: depositMode === "charge" ? paymentIntentId : null,
      declarations: declarationsSnapshot,
      terms_text: termsRequired || null,
      terms_signed_name: termsRequired ? signedName : null,
      terms_accepted_at: acceptedAt,
      matting_level: mattingLevelLabel,
      temperament_level: temperamentLevelLabel,
    })
    .select("id")
    .single();

  if (apptErr) {
    // Card already charged but we can't hold the slot (or the write failed) —
    // refund before surfacing the error, either way.
    await refundDepositIfCharged();
    if (isClashError(apptErr)) {
      return { ok: false, error: "slot_taken", message: "Sorry, that time was just taken — please pick another." };
    }
    throw apptErr;
  }

  // Confirmation email to the client — best-effort, never blocks the booking
  // (and a safe no-op until email is configured).
  try {
    const b = biz as { name?: string; logo_url?: string; address_line?: string; city?: string; postcode?: string };
    const when = start.toLocaleString("en-GB", {
      weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC",
    });
    const msg = bookingConfirmationEmail({
      businessName: b.name ?? "Your groomer",
      firstName,
      petName,
      serviceName: service.name,
      addons: addonsSnapshot?.map((a) => a.name),
      whenLabel: when,
      logoUrl: b.logo_url ?? undefined,
      address: [b.address_line, b.city, b.postcode].filter(Boolean).join(", ") || undefined,
      depositLabel:
        depositDue > 0
          ? depositMode === "charge"
            ? `Your £${depositDue} deposit has been paid — it secures your slot and comes off your total.`
            : `A £${depositDue} deposit secures your slot.`
          : undefined,
    });
    const res = await sendEmail({ to: email, subject: msg.subject, html: msg.html });
    if (!res.ok) {
      console.error("[email] client booking confirmation not sent", {
        businessId,
        to: email,
        skipped: res.skipped ?? false, // true = RESEND_API_KEY not configured
        error: res.error,
      });
    }
  } catch (err) {
    console.error("[email] client booking confirmation threw", { businessId, to: email, err });
  }

  // Alert the GROOMER too — best-effort. Resolve the account owner's email and
  // tell them a booking's come in, whether it needs confirming, and — crucially
  // — whether a deposit has already been charged (money taken before they act).
  try {
    const { data: owner } = await admin
      .from("users")
      .select("email")
      .eq("business_id", businessId)
      .order("role", { ascending: true }) // 'owner' sorts before 'staff'
      .limit(1)
      .maybeSingle();
    const to = (owner as { email?: string } | null)?.email?.trim();
    if (!to) {
      console.error("[email] groomer notification skipped — no owner email on file", { businessId });
    } else {
      const whenLabel = start.toLocaleString("en-GB", {
        weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "UTC",
      });
      const depositLabel =
        depositDue <= 0
          ? "No deposit"
          : depositMode === "charge"
            ? `£${depositDue} paid by card`
            : `£${depositDue} to collect on the day`;
      const msg = newBookingGroomerEmail({
        businessName: (biz as { name?: string }).name ?? "your business",
        petName,
        serviceName: service.name,
        whenLabel,
        clientName: [firstName, lastName].filter(Boolean).join(" ") || firstName,
        clientPhone: phone,
        addons: addonsSnapshot?.map((a) => a.name),
        depositLabel,
        depositPaid: depositMode === "charge",
        needsConfirming: !settings.autoConfirmBookings,
        manageUrl: `${SITE_URL}/appointments`,
      });
      const res = await sendEmail({ to, subject: msg.subject, html: msg.html });
      if (!res.ok) {
        console.error("[email] groomer booking notification not sent", {
          businessId,
          to,
          skipped: res.skipped ?? false, // true = RESEND_API_KEY not configured
          error: res.error,
        });
      }
    }
  } catch (err) {
    console.error("[email] groomer booking notification threw", { businessId, err });
  }

  return {
    ok: true,
    appointmentId: (appt as { id: string }).id,
    depositDue,
    depositPaid: depositMode === "charge",
    when: start.toISOString(),
  };
}

// ── helpers ─────────────────────────────────────────────────────────────────

/**
 * Digit-tail of a phone number, for tolerant matching across formats: the last
 * 9 digits after stripping spaces/punctuation, so "07123 456789" and
 * "+44 7123 456789" resolve to the same key. Empty when there aren't enough
 * digits to trust (avoids matching junk).
 */
function phoneKey(phone: string): string {
  const digits = phone.replace(/\D+/g, "");
  return digits.length >= 7 ? digits.slice(-9) : "";
}

/** A settings object when a business somehow has no row (shouldn't happen). */
function defaultishSettings(): Settings {
  return { ...DEFAULT_SETTINGS };
}
