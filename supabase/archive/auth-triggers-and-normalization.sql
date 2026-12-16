-- ============================================================================
-- RETIRED HISTORICAL SCRIPT (DO NOT RUN AGAINST PRODUCTION)
-- Superseded by forward-only migrations in supabase/migrations/
-- (specifically supabase/migrations/20261216_security_and_rls_hardening.sql).
-- Kept in supabase/archive/ strictly for historical audit reference.
-- ============================================================================
DO $$
BEGIN
  RAISE EXCEPTION 'RETIRED HISTORICAL SCRIPT — do not run against production. Use forward-only migrations in supabase/migrations/ instead.';
END
$$;
-- RightAware — Auth Triggers, Intake Normalization & Claim Automation
-- File: supabase/auth-triggers-and-normalization.sql
-- Safe to run in Supabase SQL Editor (idempotent, defensive, non-breaking).

-- ============================================================================
-- 1. Schema Normalization for Organizations
-- ============================================================================

-- Add user_id foreign key if not present
ALTER TABLE public.organizations 
ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL;

-- Multi-seat organizational membership table for institutional continuity
CREATE TABLE IF NOT EXISTS public.organization_members (
  org_id text REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  role text CHECK (role IN ('owner', 'admin', 'officer')) DEFAULT 'owner',
  created_at timestamptz DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY;

-- One-time Backfill: Bind existing auth users to their organization rows by confirmed email
UPDATE public.organizations o
   SET user_id = u.id
  FROM auth.users u
 WHERE lower(o.email) = lower(u.email)
   AND o.user_id IS NULL;

-- Ensure owners exist in organization_members for backfilled rows
INSERT INTO public.organization_members (org_id, user_id, role)
SELECT id, user_id, 'owner'
  FROM public.organizations
 WHERE user_id IS NOT NULL
ON CONFLICT (org_id, user_id) DO NOTHING;

-- ============================================================================
-- 2. Strict Row Level Security Policies (Dropping Mutable Email Debt)
-- ============================================================================

-- Drop legacy email-matching policy on organizations if it exists
DROP POLICY IF EXISTS own_orgs ON public.organizations;
DROP POLICY IF EXISTS own_org_member ON public.organizations;

-- Organization read/manage policy: strictly UUID and membership bound
CREATE POLICY own_org_member ON public.organizations
  FOR SELECT TO authenticated
  USING (
    auth.uid() = user_id 
    OR EXISTS (
      SELECT 1 FROM public.organization_members m 
      WHERE m.org_id = organizations.id AND m.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS own_org_membership_read ON public.organization_members;
CREATE POLICY own_org_membership_read ON public.organization_members
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

-- Re-point ra_update_own_organization to UUID ownership instead of email string
CREATE OR REPLACE FUNCTION public.ra_update_own_organization(
  p_id text,
  p_name text,
  p_logo_path text,
  p_description text,
  p_services text[],
  p_specialization text,
  p_location text,
  p_address text,
  p_phone text,
  p_website text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old_logo text;
  v_is_authorized boolean := false;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;

  IF coalesce(trim(coalesce(p_name, '')), '') = '' THEN
    RAISE EXCEPTION 'name is required';
  END IF;

  -- Verify ownership via immutable user_id or active organization membership
  SELECT EXISTS (
    SELECT 1 FROM public.organizations o
     WHERE o.id = p_id 
       AND (o.user_id = v_uid OR EXISTS (
         SELECT 1 FROM public.organization_members m 
          WHERE m.org_id = p_id AND m.user_id = v_uid AND m.role IN ('owner', 'admin')
       ))
  ) INTO v_is_authorized;

  IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'not your organization';
  END IF;

  SELECT logo_path INTO v_old_logo
    FROM public.organizations WHERE id = p_id;

  IF p_logo_path IS DISTINCT FROM v_old_logo
     AND (p_logo_path IS NOT NULL
          AND left(p_logo_path, length(v_uid::text) + 1) <> v_uid::text || '/') THEN
    RAISE EXCEPTION 'logo path must come from your own uploads';
  END IF;

  UPDATE public.organizations
     SET name           = p_name,
         logo_path      = p_logo_path,
         description    = p_description,
         services       = coalesce(p_services, '{}'::text[]),
         specialization = p_specialization,
         location       = p_location,
         address        = p_address,
         phone          = p_phone,
         website        = p_website,
         updated_at     = now()
   WHERE id = p_id;

  RETURN (SELECT to_jsonb(o) FROM public.organizations o WHERE o.id = p_id);
END $$;

REVOKE ALL ON FUNCTION public.ra_update_own_organization FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ra_update_own_organization TO authenticated;

-- ============================================================================
-- 3. FK-Safe Deduplication & Partial Unique Index on professionals(user_id)
-- ============================================================================
-- Enforce strict 1:1 ownership between auth.users and public.professionals
-- (for non-null user_id rows) so concurrent trigger + RPC paths are safely
-- idempotent via ON CONFLICT without TOCTOU races.
-- Child FK verification:
--   - professional_specializations: PK (professional_id, specialization) -> merged via ON CONFLICT DO NOTHING
--   - professional_reviews: PK (id) ONLY (no other unique constraint) -> safe to repoint
--   - consultations: PK (id), no ON DELETE CASCADE -> repointed before delete
--   - payments: PK (id), unique (reference), no ON DELETE CASCADE -> repointed before delete
-- ============================================================================

DO $$
DECLARE
  v_dup record;
  v_winner_id text;
  v_loser_ids text[];
BEGIN
  FOR v_dup IN
    SELECT user_id
      FROM public.professionals
     WHERE user_id IS NOT NULL
     GROUP BY user_id
    HAVING count(*) > 1
  LOOP
    SELECT id INTO v_winner_id
      FROM public.professionals
     WHERE user_id = v_dup.user_id
     ORDER BY
       CASE verification_status
         WHEN 'verified'   THEN 1
         WHEN 'pending'    THEN 2
         WHEN 'unverified' THEN 3
         WHEN 'rejected'   THEN 4
         ELSE 5
       END ASC,
       updated_at DESC NULLS LAST,
       created_at DESC NULLS LAST,
       id DESC
     LIMIT 1;

    SELECT array_agg(id) INTO v_loser_ids
      FROM public.professionals
     WHERE user_id = v_dup.user_id
       AND id <> v_winner_id;

    IF v_loser_ids IS NOT NULL AND array_length(v_loser_ids, 1) > 0 THEN
      INSERT INTO public.professional_specializations (professional_id, specialization)
      SELECT v_winner_id, s.specialization
        FROM public.professional_specializations s
       WHERE s.professional_id = ANY(v_loser_ids)
      ON CONFLICT (professional_id, specialization) DO NOTHING;

      UPDATE public.consultations
         SET professional_id = v_winner_id
       WHERE professional_id = ANY(v_loser_ids);

      UPDATE public.payments
         SET professional_id = v_winner_id
       WHERE professional_id = ANY(v_loser_ids);

      UPDATE public.professional_reviews
         SET professional_id = v_winner_id
       WHERE professional_id = ANY(v_loser_ids);

      INSERT INTO public.audit_logs (actor, action, entity, entity_id, meta)
      VALUES (
        v_dup.user_id,
        'deduplicate_professional_rows',
        'professionals',
        v_winner_id,
        jsonb_build_object('removed_ids', to_jsonb(v_loser_ids))
      );

      DELETE FROM public.professionals
       WHERE id = ANY(v_loser_ids);
    END IF;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS professionals_user_id_uniq
  ON public.professionals (user_id)
  WHERE user_id IS NOT NULL;

-- ============================================================================
-- 4. Single-Owner Intake Trigger on auth.users (AFTER INSERT)
-- ============================================================================
-- * Citizen signups (path = 'user' or unset) only touch public.profiles
--   (isolated fail-open block) and never enter partner intake branches.
-- * Partner signups (professional / organisation) parse optional metadata
--   defensively and FAIL LOUD if the partner insert itself fails, so GoTrue
--   never strands an auth.users account without an application record.
-- * search_path includes extensions so pgcrypto's gen_random_bytes resolves.
-- * Uses ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO NOTHING for
--   concurrency-safe idempotency.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.tr_handle_user_signup_intake()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_path text;
  v_name text;
  v_phone text;
  v_prof_id text;
  v_inserted_prof_id text;
  v_org_id text;
  v_inserted_org_id text;
  v_specs text[];
  v_services text[];
  v_langs text[];
  v_elem text;
BEGIN
  -- Always populate base public profile (fail-open for citizen resilience)
  v_name := coalesce(nullif(trim(NEW.raw_user_meta_data->>'name'), ''), 'Member');
  v_phone := nullif(trim(NEW.raw_user_meta_data->>'phone'), '');

  BEGIN
    INSERT INTO public.profiles (id, name, email, phone, state, language, created_at, updated_at)
    VALUES (
      NEW.id,
      v_name,
      NEW.email,
      v_phone,
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'state'), ''), ''),
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'language'), ''), 'English'),
      now(),
      now()
    ) ON CONFLICT (id) DO UPDATE
      SET name = EXCLUDED.name,
          email = EXCLUDED.email,
          updated_at = now();
  EXCEPTION WHEN OTHERS THEN
    -- Fail open for base profile only so citizen signups are not blocked
    RAISE WARNING 'RightAware: profiles insert notice: %', SQLERRM;
  END;

  v_path := lower(coalesce(nullif(trim(NEW.raw_user_meta_data->>'path'), ''), 'user'));

  -- PATHWAY A: Legal Professional Application (fail-loud; no silent swallow)
  IF v_path = 'professional' THEN
    v_specs := ARRAY[]::text[];
    IF jsonb_typeof(NEW.raw_user_meta_data->'specializations') = 'array' THEN
      FOR v_elem IN SELECT jsonb_array_elements_text(NEW.raw_user_meta_data->'specializations') LOOP
        IF v_elem IS NOT NULL AND trim(v_elem) <> '' THEN
          v_specs := array_append(v_specs, trim(v_elem));
        END IF;
      END LOOP;
    END IF;

    v_langs := ARRAY[]::text[];
    IF jsonb_typeof(NEW.raw_user_meta_data->'languages') = 'array' THEN
      FOR v_elem IN SELECT jsonb_array_elements_text(NEW.raw_user_meta_data->'languages') LOOP
        IF v_elem IS NOT NULL AND trim(v_elem) <> '' THEN
          v_langs := array_append(v_langs, trim(v_elem));
        END IF;
      END LOOP;
    END IF;
    IF coalesce(array_length(v_langs, 1), 0) = 0 THEN
      v_langs := ARRAY['English']::text[];
    END IF;

    v_prof_id := 'prof-' || encode(gen_random_bytes(6), 'hex');

    INSERT INTO public.professionals (
      id, user_id, name, photo_path, qualification, experience_yrs,
      location, languages, bio, consultation_options, fee_note,
      availability, verification_status, verification_source, is_demo,
      rating_avg, ratings_count, created_at, updated_at
    ) VALUES (
      v_prof_id,
      NEW.id,
      v_name,
      nullif(trim(NEW.raw_user_meta_data->>'photo_path'), ''),
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'qualification'), ''), 'Legal Practitioner'),
      nullif(trim(NEW.raw_user_meta_data->>'experience_yrs'), ''),
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'location'), ''), 'Lagos'),
      v_langs,
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'bio'), ''), 'Application submitted via RightAware registration.'),
      v_specs,
      nullif(trim(NEW.raw_user_meta_data->>'fee_note'), ''),
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'availability'), ''), 'Open to new requests'),
      'pending', -- HARDCODED: client cannot forge verified status
      'Registered via RightAware signup pathway',
      false,
      0,
      0,
      now(),
      now()
    )
    ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO NOTHING
    RETURNING id INTO v_inserted_prof_id;

    IF v_inserted_prof_id IS NOT NULL AND coalesce(array_length(v_specs, 1), 0) > 0 THEN
      INSERT INTO public.professional_specializations (professional_id, specialization)
      SELECT v_inserted_prof_id, s
        FROM unnest(v_specs) AS s
      ON CONFLICT (professional_id, specialization) DO NOTHING;
    END IF;

  -- PATHWAY B: Organisation Application (fail-loud; no silent swallow)
  ELSIF v_path = 'organisation' OR v_path = 'organization' THEN
    v_services := ARRAY[]::text[];
    IF jsonb_typeof(NEW.raw_user_meta_data->'services') = 'array' THEN
      FOR v_elem IN SELECT jsonb_array_elements_text(NEW.raw_user_meta_data->'services') LOOP
        IF v_elem IS NOT NULL AND trim(v_elem) <> '' THEN
          v_services := array_append(v_services, trim(v_elem));
        END IF;
      END LOOP;
    END IF;

    v_org_id := 'org-' || encode(gen_random_bytes(6), 'hex');

    INSERT INTO public.organizations (
      id, user_id, name, description, services, specialization,
      location, address, phone, email, website, verification_status,
      verification_source, source_note, created_at, updated_at
    ) VALUES (
      v_org_id,
      NEW.id,
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'org_name'), ''), v_name),
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'description'), ''), 'Organisation application submitted via signup.'),
      v_services,
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'specialization'), ''), 'Civil Society & Legal Aid'),
      coalesce(nullif(trim(NEW.raw_user_meta_data->>'location'), ''), 'Lagos'),
      nullif(trim(NEW.raw_user_meta_data->>'address'), ''),
      v_phone,
      NEW.email,
      nullif(trim(NEW.raw_user_meta_data->>'website'), ''),
      'pending', -- HARDCODED: client cannot forge verified status
      nullif(trim(NEW.raw_user_meta_data->>'verification_source'), ''),
      'Registered via RightAware signup pathway',
      now(),
      now()
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING id INTO v_inserted_org_id;

    IF v_inserted_org_id IS NOT NULL THEN
      INSERT INTO public.organization_members (org_id, user_id, role)
      VALUES (v_inserted_org_id, NEW.id, 'owner')
      ON CONFLICT (org_id, user_id) DO NOTHING;
    END IF;
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS tr_user_signup_intake ON auth.users;
CREATE TRIGGER tr_user_signup_intake
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.tr_handle_user_signup_intake();

-- ============================================================================
-- 5. Seed Row Claiming Trigger (AFTER UPDATE OF email_confirmed_at)
-- ============================================================================
-- Only runs when email is cryptographically verified (email_confirmed_at IS NOT NULL).
-- Claims pre-existing unowned organization seed rows safely without allowing impostors.
-- NOTE: public.professionals intentionally has NO email column; professional
-- accounts are always bound via immutable user_id. Do not reference p.email here.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.tr_handle_user_email_confirmed_claim()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_org_id text;
BEGIN
  -- Claim pre-existing unowned organization directory records
  FOR v_org_id IN
    SELECT id FROM public.organizations
     WHERE lower(email) = lower(NEW.email)
       AND user_id IS NULL
  LOOP
    UPDATE public.organizations
       SET user_id = NEW.id,
           updated_at = now()
     WHERE id = v_org_id;

    INSERT INTO public.organization_members (org_id, user_id, role)
    VALUES (v_org_id, NEW.id, 'owner')
    ON CONFLICT (org_id, user_id) DO NOTHING;
  END LOOP;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS tr_user_email_confirmed_claim ON auth.users;
CREATE TRIGGER tr_user_email_confirmed_claim
  AFTER UPDATE OF email_confirmed_at ON auth.users
  FOR EACH ROW
  WHEN (NEW.email_confirmed_at IS NOT NULL AND OLD.email_confirmed_at IS NULL)
  EXECUTE FUNCTION public.tr_handle_user_email_confirmed_claim();

-- ============================================================================
-- 6. Locked-Down Professional Resubmission RPC (rejected/unverified -> pending)
-- ============================================================================
-- Authenticated users have NO direct table UPDATE policy on public.professionals.
-- A rejected or unverified applicant re-applies solely through this RPC, which:
--   1) locks their single row by auth.uid();
--   2) enforces the state transition (rejected | unverified -> pending only);
--   3) snapshots the previous state/decision into public.audit_logs;
--   4) resets verified_at = NULL and replaces professional_specializations.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.ra_resubmit_professional(
  p_name text,
  p_qualification text,
  p_experience_yrs text,
  p_location text,
  p_languages text[],
  p_bio text,
  p_consultation_options text[],
  p_fee_note text,
  p_availability text,
  p_photo_path text,
  p_specs text[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old public.professionals%rowtype;
  v_langs text[];
  v_opts text[];
  v_specs text[];
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'sign in required';
  END IF;

  IF coalesce(trim(coalesce(p_name, '')), '') = '' THEN
    RAISE EXCEPTION 'name is required';
  END IF;

  SELECT * INTO v_old
    FROM public.professionals
   WHERE user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no existing professional application found for this account';
  END IF;

  IF v_old.verification_status = 'verified' THEN
    RAISE EXCEPTION 'this account already has a verified professional record';
  END IF;

  IF v_old.verification_status = 'pending' THEN
    RAISE EXCEPTION 'your professional application is already pending review';
  END IF;

  IF v_old.verification_status NOT IN ('rejected', 'unverified') THEN
    RAISE EXCEPTION 'application cannot be resubmitted from status %', v_old.verification_status;
  END IF;

  -- Preserve prior rejection/decision snapshot for administrator auditability
  INSERT INTO public.audit_logs (actor, action, entity, entity_id, meta)
  VALUES (
    v_uid,
    'resubmit_application',
    'professionals',
    v_old.id,
    jsonb_build_object(
      'previous_status', v_old.verification_status,
      'previous_verified_at', v_old.verified_at,
      'previous_updated_at', v_old.updated_at,
      'previous_verification_source', v_old.verification_source,
      'previous_qualification', v_old.qualification,
      'previous_location', v_old.location,
      'previous_bio', v_old.bio
    )
  );

  SELECT coalesce(array_agg(trim(x)), ARRAY[]::text[]) INTO v_langs
    FROM unnest(coalesce(p_languages, '{}'::text[])) AS x
   WHERE x IS NOT NULL AND trim(x) <> '';
  IF coalesce(array_length(v_langs, 1), 0) = 0 THEN
    v_langs := ARRAY['English']::text[];
  END IF;

  SELECT coalesce(array_agg(trim(x)), ARRAY[]::text[]) INTO v_opts
    FROM unnest(coalesce(p_consultation_options, '{}'::text[])) AS x
   WHERE x IS NOT NULL AND trim(x) <> '';

  SELECT coalesce(array_agg(trim(x)), ARRAY[]::text[]) INTO v_specs
    FROM unnest(coalesce(p_specs, v_opts, '{}'::text[])) AS x
   WHERE x IS NOT NULL AND trim(x) <> '';

  UPDATE public.professionals
     SET name                 = trim(p_name),
         qualification        = coalesce(nullif(trim(p_qualification), ''), 'Legal Practitioner'),
         experience_yrs       = nullif(trim(p_experience_yrs), ''),
         location             = coalesce(nullif(trim(p_location), ''), 'Lagos'),
         languages            = v_langs,
         bio                  = coalesce(nullif(trim(p_bio), ''), 'Application resubmitted via RightAware registration.'),
         consultation_options = v_opts,
         fee_note             = nullif(trim(p_fee_note), ''),
         availability         = coalesce(nullif(trim(p_availability), ''), 'Open to new requests'),
         photo_path           = coalesce(nullif(trim(p_photo_path), ''), v_old.photo_path),
         verification_status  = 'pending',
         verified_at          = NULL,
         is_demo              = false,
         verification_source  = 'Resubmitted by applicant after prior decision',
         updated_at           = now()
   WHERE id = v_old.id
     AND user_id = v_uid;

  DELETE FROM public.professional_specializations
   WHERE professional_id = v_old.id;

  IF coalesce(array_length(v_specs, 1), 0) > 0 THEN
    INSERT INTO public.professional_specializations (professional_id, specialization)
    SELECT v_old.id, s
      FROM unnest(v_specs) AS s
    ON CONFLICT (professional_id, specialization) DO NOTHING;
  END IF;

  RETURN (SELECT to_jsonb(p) FROM public.professionals p WHERE p.id = v_old.id);
END $$;

REVOKE ALL ON FUNCTION public.ra_resubmit_professional(text,text,text,text,text[],text,text[],text,text,text,text[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ra_resubmit_professional(text,text,text,text,text[],text,text[],text,text,text,text[]) TO authenticated;
