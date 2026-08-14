-- ===========================================================================
-- GroomOS — Awards signup: 60-day trial for ?ref=awards, and persist referrer
-- ---------------------------------------------------------------------------
-- The /awards page (official Pet Tech Partner of the Pet Industry Awards 2026)
-- sends grooming entrants to /signup?ref=awards. This migration:
--   1. adds businesses.signup_ref, so the referrer is stored on the tenant and
--      you can filter the cohort later:
--        select name, created_at from public.businesses where signup_ref = 'awards';
--   2. updates the signup trigger so an 'awards' referrer gets a 60-DAY trial;
--      everyone else keeps the standard 30 days.
--
-- TRIAL LENGTH ONLY — pricing, Stripe and auth are untouched. The signup page
-- passes signup_ref in the new user's metadata; this trigger reads it. The
-- referrer is a marketing tag, not an entitlement, so no gating is added.
--
-- Note: only the FUNCTION body is replaced (create or replace) — the existing
-- on_auth_user_created trigger keeps pointing at it with no drop, so there is
-- no window where a signup could miss provisioning.
--
-- HOW TO RUN: Supabase Dashboard -> SQL Editor -> New query -> paste ALL of this
-- -> Run. Safe to re-run (idempotent). Expect "Success. No rows returned".
-- ===========================================================================

-- 1) Store the signup referrer on the tenant.
alter table public.businesses
  add column if not exists signup_ref text;

create index if not exists businesses_signup_ref_idx
  on public.businesses (signup_ref);

-- 2) Teach the signup trigger to honour the referrer. This is migration 0002's
--    function with two additions: it reads signup_ref from the new user's
--    metadata, stores it on the business, and sets a 60-day trial for 'awards'
--    (everyone else stays on the standard 30 days).
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  new_business_id uuid;
  biz_name text := coalesce(
    nullif(trim(new.raw_user_meta_data ->> 'business_name'), ''),
    'My grooming business'
  );
  -- Referrer from signup (?ref=...), e.g. 'awards' from the Pet Industry Awards
  -- landing page. Stored on the tenant; drives the trial length below.
  ref text := nullif(trim(new.raw_user_meta_data ->> 'signup_ref'), '');
  trial_days int := case when ref = 'awards' then 60 else 30 end;
begin
  -- 1) the tenant — awards entrants get 60 days, everyone else the standard 30
  insert into public.businesses (name, signup_ref, trial_ends_at)
  values (biz_name, ref, now() + make_interval(days => trial_days))
  returning id into new_business_id;

  -- 2) the owner profile, linked to the tenant
  insert into public.users (id, business_id, email, full_name, role)
  values (
    new.id,
    new_business_id,
    new.email,
    nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''),
    'owner'
  );

  -- 3) a default settings row (matches DEFAULT_SETTINGS in lib/pricing.ts)
  insert into public.settings (business_id)
  values (new_business_id);

  return new;
end;
$$;

-- Quick self-check (optional):
-- select name, signup_ref, trial_ends_at
--   from public.businesses order by created_at desc limit 5;
