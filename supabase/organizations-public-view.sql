-- RightAware — Public Organizations Security-Barrier View & PII Lockdown
-- File: supabase/organizations-public-view.sql
-- Safe to re-run in Supabase SQL Editor (idempotent).
--
-- DEPLOYMENT ORDER (ZERO-DOWNTIME CUTOVER):
--   1. Run THIS SQL file against your live Supabase database FIRST and verify:
--        SELECT id, name FROM public.public_organizations LIMIT 5;
--   2. ONLY THEN deploy the updated frontend (organizations.html + resources.html)
--      which switches anonymous reads from `organizations` to `public_organizations`
--      and `organization_contacts`.
--
-- WHY THIS EXISTS:
--   `supabase/fix-access.sql` granted table-wide SELECT to `anon` and `authenticated`,
--   while `pub_read_orgs` in `supabase/schema.sql` exposed ALL columns (including
--   private applicant `email`, `phone`, `verification_source`, `source_note`, and
--   `user_id`) on every `verification_status = 'verified'` row.
--
-- SECURITY DESIGN:
--   - `WITH (security_barrier = true)` prevents query optimizer pushdown leaks.
--   - `security_invoker` intentionally stays FALSE (PostgreSQL default) so `anon`
--     and non-owner `authenticated` users can query `public.public_organizations`
--     while direct `SELECT` on `public.organizations` is revoked/locked down.
--     NOTE: Do NOT flip this view to `security_invoker = true` without restoring
--     column-scoped SELECT grants, or `anon` reads on organizations.html will fail.
--   - Owner reads (`own_org_member` / `own_orgs`), admin/editor management (`edit_orgs`),
--     and applicant inserts (`apply_orgs`) on `public.organizations` are preserved.

-- 1. Create restricted security-barrier public view (no email, phone, user_id, or internal audit notes)
CREATE OR REPLACE VIEW public.public_organizations
WITH (security_barrier = true) AS
SELECT
  id,
  name,
  logo_path,
  description,
  services,
  specialization,
  location,
  address,
  website,
  verification_status,
  verified_at,
  acronym,
  country,
  state,
  city,
  org_type,
  rights_areas,
  who_they_help,
  coverage_area,
  directory_url,
  keywords,
  source_url,
  created_at,
  updated_at
FROM public.organizations
WHERE verification_status = 'verified';

GRANT SELECT ON public.public_organizations TO anon, authenticated;

-- 2. Drop overly broad public SELECT policy on base `public.organizations` table
DROP POLICY IF EXISTS pub_read_orgs ON public.organizations;

-- 3. Revoke anonymous SELECT on base `public.organizations` table (PII protection)
REVOKE SELECT ON public.organizations FROM anon;
