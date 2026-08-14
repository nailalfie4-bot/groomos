import type { Metadata } from "next";
import Link from "next/link";
import {
  ArrowRight,
  Award,
  Check,
  Gauge,
  Link2,
  Lock,
  PawPrint,
  ShieldCheck,
  Trophy,
  type LucideIcon,
} from "lucide-react";
import { Logo } from "@/components/logo";
import { Badge } from "@/components/ui/badge";

/**
 * /awards — the Pet Industry Awards 2026 partner landing page.
 *
 * Cold mobile traffic (Instagram stories, the awards email, the entry form) who
 * were just told they've "unlocked" something. So: one focused offer, readable
 * in ~30 seconds, no countdown / testimonials / FAQ. A server component with no
 * client JS — it paints fast and can export metadata + an OG image. It reuses
 * the site's tokens, Logo and Badge; the CTAs mirror the primary <Button> look
 * as styled <Link>s straight into the existing /signup flow.
 */

const SITE_URL = "https://groomos.vercel.app";
const OG_TITLE = "60 days of GroomOS, free — Pet Industry Awards 2026";
const OG_DESCRIPTION =
  "GroomOS is the official UK Pet Tech Partner of the Pet Industry Awards 2026. Grooming category entrants get 60 days free — no card required.";

export const metadata: Metadata = {
  title: "GroomOS — Official Pet Tech Partner · Pet Industry Awards 2026",
  description: OG_DESCRIPTION,
  alternates: { canonical: "/awards" },
  openGraph: {
    type: "website",
    siteName: "GroomOS",
    url: `${SITE_URL}/awards`,
    title: OG_TITLE,
    description: OG_DESCRIPTION,
  },
  twitter: {
    card: "summary_large_image",
    title: OG_TITLE,
    description: OG_DESCRIPTION,
  },
};

// Every CTA lands in the existing signup flow. `ref=awards` is a harmless tag
// (signup ignores unknown params) that lets the awards cohort be spotted later.
const SIGNUP_HREF = "/signup?ref=awards";

// Primary CTA styling, mirroring <Button variant="primary" size="lg"> so a
// plain <Link> matches the rest of the site without pulling in client JS.
const CTA_PRIMARY =
  "relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-all duration-fast ease-out-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas h-12 px-6 text-base bg-accent text-ink-inverse shadow-xs hover:bg-accent-600 active:bg-accent-700";

// Closing CTA sits on the solid accent panel, so it flips to a white button —
// same trick the homepage's closing CTA uses.
const CTA_ON_ACCENT =
  "relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition-all duration-fast ease-out-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface/60 focus-visible:ring-offset-2 focus-visible:ring-offset-accent h-12 px-6 text-base bg-surface text-ink shadow-md hover:bg-canvas";

const BENEFITS: { icon: LucideIcon; text: string }[] = [
  { icon: Link2, text: "A booking link for your bio — clients book themselves in." },
  { icon: ShieldCheck, text: "Deposits taken up front, so no-shows can’t hurt you." },
  { icon: Gauge, text: "Coat notes, temperament and breed timings built in." },
  { icon: PawPrint, text: "All your client and dog records in one place." },
];

export default function AwardsPage() {
  return (
    <div className="min-h-screen bg-canvas">
      {/* Slim header — brand + a quiet door into the app for existing users */}
      <header className="border-b border-DEFAULT bg-canvas/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-5 sm:px-8">
          <Link href="/" aria-label="GroomOS home">
            <Logo />
          </Link>
          <Link
            href="/login"
            className="rounded-lg px-2 py-1.5 text-sm font-medium text-ink-muted transition-colors hover:text-ink"
          >
            Log in
          </Link>
        </div>
      </header>

      <main>
        {/* Hero — the offer, stated plainly, with the CTA above the fold */}
        <section className="relative overflow-hidden">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 -top-28 z-0 mx-auto h-80 max-w-2xl rounded-full bg-accent-100/45 blur-3xl"
          />
          <div className="relative mx-auto max-w-3xl px-5 pb-14 pt-12 text-center sm:pb-16 sm:pt-16">
            <Badge tone="accent" className="mb-5">
              <Award className="h-3.5 w-3.5" />
              Official UK Pet Tech Partner
            </Badge>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">
              Pet Industry Awards 2026
            </p>
            <h1 className="mt-3 font-display text-[34px] font-semibold leading-[1.06] tracking-[-0.015em] text-ink text-balance sm:text-[48px]">
              Your awards entry unlocks{" "}
              <span className="text-accent">60 days of GroomOS, free.</span>
            </h1>
            <p className="mx-auto mt-5 max-w-md text-base leading-relaxed text-ink-muted sm:text-lg">
              For Pet Industry Awards grooming entrants — full access for 60 days.
              No card required.
            </p>
            <div className="mt-8 flex justify-center">
              <Link href={SIGNUP_HREF} className={`${CTA_PRIMARY} w-full sm:w-auto`}>
                Start your 60 days free
                <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
            <p className="mt-4 text-xs text-ink-muted">
              No card needed · about two minutes to set up.
            </p>
          </div>
        </section>

        {/* What you get — four short lines */}
        <section className="border-t border-DEFAULT bg-surface">
          <div className="mx-auto max-w-3xl px-5 py-14 sm:px-8 sm:py-16">
            <p className="text-center text-xs font-semibold uppercase tracking-[0.18em] text-accent">
              What you get
            </p>
            <h2 className="mx-auto mt-3 max-w-md text-center font-display text-[26px] font-semibold leading-[1.1] tracking-[-0.01em] text-ink text-balance sm:text-[32px]">
              Everything a busy groomer needs, from day one
            </h2>
            <ul className="mx-auto mt-8 grid max-w-xl gap-3 sm:grid-cols-2 sm:gap-4">
              {BENEFITS.map(({ icon: Icon, text }) => (
                <li
                  key={text}
                  className="flex items-start gap-3 rounded-2xl border border-DEFAULT bg-canvas p-4 shadow-card sm:p-5"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-100 text-accent-700">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="pt-1 text-sm leading-snug text-ink sm:text-[15px]">{text}</span>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Regional winners — the extra prize, kept to one line */}
        <section className="border-t border-DEFAULT bg-canvas">
          <div className="mx-auto max-w-3xl px-5 py-10 sm:px-8 sm:py-12">
            <div className="flex items-center gap-3 rounded-2xl border border-accent/20 bg-accent-50 px-5 py-4 text-center sm:justify-center sm:text-left">
              <Trophy className="h-5 w-5 shrink-0 text-accent-700" />
              <p className="text-sm font-medium text-accent-700 sm:text-base">
                Regional winners get a further 12 months free from November.
              </p>
            </div>
          </div>
        </section>

        {/* Closing CTA — the offer again, at the bottom */}
        <section className="border-t border-DEFAULT bg-surface">
          <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8 sm:py-20">
            <div className="relative overflow-hidden rounded-3xl bg-accent px-6 py-12 text-center shadow-xl sm:px-12 sm:py-16">
              <div
                aria-hidden
                className="pointer-events-none absolute inset-0 bg-gradient-to-br from-accent-400/40 via-transparent to-accent-700/30"
              />
              <div className="relative">
                <h2 className="mx-auto max-w-md font-display text-[26px] font-semibold leading-tight tracking-tight text-ink-inverse text-balance sm:text-[36px]">
                  Claim your 60 days free
                </h2>
                <p className="mx-auto mt-4 max-w-sm text-sm text-ink-inverse/80 sm:text-base">
                  Set up your booking page today — no card, nothing to cancel.
                </p>
                <div className="mt-7 flex justify-center">
                  <Link href={SIGNUP_HREF} className={`${CTA_ON_ACCENT} w-full sm:w-auto`}>
                    Start your 60 days free
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
                <p className="mx-auto mt-5 max-w-md text-xs text-ink-inverse/75">
                  Official UK Pet Tech Partner · Pet Industry Awards 2026
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Footer — minimal, matching the site */}
        <footer className="border-t border-DEFAULT">
          <div className="mx-auto flex max-w-3xl flex-col items-center justify-between gap-4 px-5 py-8 sm:flex-row sm:px-8">
            <Logo />
            <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-xs text-ink-muted">
              <Link href="/login" className="transition-colors hover:text-ink">
                Log in
              </Link>
              <Link href="/privacy" className="transition-colors hover:text-ink">
                Privacy
              </Link>
              <Link href="/terms" className="transition-colors hover:text-ink">
                Terms
              </Link>
            </div>
            <span className="inline-flex items-center gap-1 text-xs text-ink-subtle">
              <Lock className="h-3 w-3" /> Payments powered by Stripe
            </span>
          </div>
        </footer>
      </main>
    </div>
  );
}
