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
-- RightAware — One-off Data Remediation & Backfill for Stranded Applications
-- File: supabase/backfill-stranded-applications.sql
-- Run ONCE in the Supabase SQL Editor AFTER supabase/auth-triggers-and-normalization.sql.
-- Safe to re-run (idempotent via ON CONFLICT and unambiguous matching guards).
--
-- WHAT THIS REMEDIATES:
--  1) Unlinked public.professionals rows (user_id IS NULL) created manually via
--     admin.html's "Create application record from this copy" button, where an
--     unambiguous match exists via contact_messages -> auth.users(email).
--  2) Stranded auth.users signups (raw_user_meta_data->>'path' = 'professional')
--     whose row in public.professionals was never created (e.g., when
--     gen_random_bytes failed silently or email confirmation aborted).
--  3) Stranded auth.users signups (path IN ('organisation', 'organization'))
--     missing a public.organizations / public.organization_members row.

-- ============================================================================
-- 0. Dry-run preview queries (OPTIONAL — run read-only first before mutating,
--    or wrap the whole file in BEGIN; ... ROLLBACK; to test safely)
-- ============================================================================
-- Preview A: unlinked professionals matched unambiguously to contact_messages + auth.users
-- SELECT p.id AS prof_id, p.name, p.verification_status, m.email, u.id AS candidate_user_id
--   FROM public.professionals p
--   JOIN public.contact_messages m
--     ON m.topic LIKE 'Application%'
--    AND m.message ~* 'PROFESSIONAL APPLICATION'
--    AND lower(trim(coalesce(substring(m.message FROM '(?m)^Name:[ \t]*([^\r\n]+)'), ''))) = lower(trim(p.name))
--   JOIN auth.users u ON lower(u.email) = lower(trim(m.email))
--  WHERE p.user_id IS NULL;
--
-- Preview B: stranded professional signups in auth.users with no professionals row
-- SELECT u.id, u.email, u.created_at, u.raw_user_meta_data->>'qualification' AS qualification
--   FROM auth.users u
--  WHERE lower(coalesce(nullif(trim(u.raw_user_meta_data->>'path'), ''), '')) = 'professional'
--    AND NOT EXISTS (SELECT 1 FROM public.professionals p WHERE p.user_id = u.id);
--
-- Preview C: stranded organisation signups in auth.users with no organizations row
-- SELECT u.id, u.email, u.created_at, u.raw_user_meta_data->>'org_name' AS org_name
--   FROM auth.users u
--  WHERE lower(coalesce(nullif(trim(u.raw_user_meta_data->>'path'), ''), '')) IN ('organisation', 'organization')
--    AND NOT EXISTS (
--      SELECT 1 FROM public.organizations o
--       WHERE o.user_id = u.id OR lower(coalesce(o.email, '')) = lower(coalesce(u.email, ''))
--    );

-- ============================================================================
-- 1. Reconcile unlinked public.professionals rows (user_id IS NULL)
-- ============================================================================
DO $$
DECLARE
  v_rec record;
  v_user_id uuid;
  v_user_count int;
  v_prof_count int;
BEGIN
  SET LOCAL search_path = public, extensions;

  FOR v_rec IN
    SELECT DISTINCT
      p.id AS prof_id,
      lower(trim(m.email)) AS msg_email,
      lower(trim(p.name)) AS prof_name
    FROM public.professionals p
    JOIN public.contact_messages m
      ON m.topic LIKE 'Application%'
     AND m.message ~* 'PROFESSIONAL APPLICATION'
     AND lower(trim(coalesce(substring(m.message FROM '(?m)^Name:[ \t]*([^\r\n]+)'), ''))) = lower(trim(p.name))
    WHERE p.user_id IS NULL
      AND coalesce(trim(m.email), '') <> ''
  LOOP
    -- Guard against ambiguous name/email matches before linking
    SELECT count(*) INTO v_prof_count
      FROM public.professionals p2
     WHERE p2.user_id IS NULL
       AND lower(trim(p2.name)) = v_rec.prof_name;

    SELECT count(*), min(u.id::text)::uuid INTO v_user_count, v_user_id
      FROM auth.users u
     WHERE lower(u.email) = v_rec.msg_email;

    IF v_prof_count = 1 AND v_user_count = 1 AND v_user_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.professionals p3 WHERE p3.user_id = v_user_id) THEN
        UPDATE public.professionals
           SET user_id = v_user_id,
               updated_at = now()
         WHERE id = v_rec.prof_id
           AND user_id IS NULL;

        IF FOUND THEN
          INSERT INTO public.audit_logs (actor, action, entity, entity_id, meta)
          VALUES (
            v_user_id,
            'reconcile_unlinked_professional',
            'professionals',
            v_rec.prof_id,
            jsonb_build_object('matched_email', v_rec.msg_email)
          );
        END IF;
      END IF;
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 2. Backfill stranded professional signups from auth.users metadata
-- ============================================================================
DO $$
DECLARE
  v_u record;
  v_name text;
  v_prof_id text;
  v_inserted_id text;
  v_specs text[];
  v_langs text[];
  v_elem text;
BEGIN
  SET LOCAL search_path = public, extensions;

  FOR v_u IN
    SELECT u.id, u.email, u.raw_user_meta_data, u.created_at
      FROM auth.users u
     WHERE lower(coalesce(nullif(trim(u.raw_user_meta_data->>'path'), ''), '')) = 'professional'
       AND NOT EXISTS (
         SELECT 1 FROM public.professionals p WHERE p.user_id = u.id
       )
  LOOP
    v_name := coalesce(nullif(trim(v_u.raw_user_meta_data->>'name'), ''), split_part(coalesce(v_u.email, ''), '@', 1), 'Member');

    v_specs := ARRAY[]::text[];
    IF jsonb_typeof(v_u.raw_user_meta_data->'specializations') = 'array' THEN
      FOR v_elem IN SELECT jsonb_array_elements_text(v_u.raw_user_meta_data->'specializations') LOOP
        IF v_elem IS NOT NULL AND trim(v_elem) <> '' THEN
          v_specs := array_append(v_specs, trim(v_elem));
        END IF;
      END LOOP;
    END IF;

    v_langs := ARRAY[]::text[];
    IF jsonb_typeof(v_u.raw_user_meta_data->'languages') = 'array' THEN
      FOR v_elem IN SELECT jsonb_array_elements_text(v_u.raw_user_meta_data->'languages') LOOP
        IF v_elem IS NOT NULL AND trim(v_elem) <> '' THEN
          v_langs := array_append(v_langs, trim(v_elem));
        END IF;
      END LOOP;
    END IF;
    IF coalesce(array_length(v_langs, 1), 0) = 0 THEN
      v_langs := ARRAY['English']::text[];
    END IF;

    v_prof_id := 'prof-' || encode(gen_random_bytes(6), 'hex');
    v_inserted_id := NULL;

    INSERT INTO public.professionals (
      id, user_id, name, photo_path, qualification, experience_yrs,
      location, languages, bio, consultation_options, fee_note,
      availability, verification_status, verification_source, is_demo,
      rating_avg, ratings_count, created_at, updated_at
    ) VALUES (
      v_prof_id,
      v_u.id,
      v_name,
      nullif(trim(v_u.raw_user_meta_data->>'photo_path'), ''),
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'qualification'), ''), 'Legal Practitioner'),
      nullif(trim(v_u.raw_user_meta_data->>'experience_yrs'), ''),
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'location'), ''), 'Lagos'),
      v_langs,
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'bio'), ''), 'Application backfilled from RightAware registration.'),
      v_specs,
      nullif(trim(v_u.raw_user_meta_data->>'fee_note'), ''),
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'availability'), ''), 'Open to new requests'),
      'pending',
      'Backfilled from stranded signup metadata',
      false,
      0,
      0,
      coalesce(v_u.created_at, now()),
      now()
    )
    ON CONFLICT (user_id) WHERE user_id IS NOT NULL DO NOTHING
    RETURNING id INTO v_inserted_id;

    IF v_inserted_id IS NOT NULL THEN
      IF coalesce(array_length(v_specs, 1), 0) > 0 THEN
        INSERT INTO public.professional_specializations (professional_id, specialization)
        SELECT v_inserted_id, s
          FROM unnest(v_specs) AS s
        ON CONFLICT (professional_id, specialization) DO NOTHING;
      END IF;

      INSERT INTO public.audit_logs (actor, action, entity, entity_id, meta)
      VALUES (
        v_u.id,
        'backfill_stranded_application',
        'professionals',
        v_inserted_id,
        jsonb_build_object('email', v_u.email, 'source', 'auth.users.raw_user_meta_data')
      );
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 3. Backfill stranded organisation signups & unlinked organization rows
-- ============================================================================
DO $$
DECLARE
  v_u record;
  v_name text;
  v_phone text;
  v_org_id text;
  v_inserted_org_id text;
  v_services text[];
  v_elem text;
BEGIN
  SET LOCAL search_path = public, extensions;

  -- First bind any unowned organization rows matching auth.users email
  FOR v_u IN
    SELECT u.id AS uid, u.email AS email, o.id AS org_id
      FROM auth.users u
      JOIN public.organizations o
        ON lower(o.email) = lower(u.email)
     WHERE o.user_id IS NULL
  LOOP
    UPDATE public.organizations
       SET user_id = v_u.uid,
           updated_at = now()
     WHERE id = v_u.org_id
       AND user_id IS NULL;

    INSERT INTO public.organization_members (org_id, user_id, role)
    VALUES (v_u.org_id, v_u.uid, 'owner')
    ON CONFLICT (org_id, user_id) DO NOTHING;
  END LOOP;

  -- Backfill missing organization rows from auth.users metadata
  FOR v_u IN
    SELECT u.id, u.email, u.raw_user_meta_data, u.created_at
      FROM auth.users u
     WHERE lower(coalesce(nullif(trim(u.raw_user_meta_data->>'path'), ''), '')) IN ('organisation', 'organization')
       AND NOT EXISTS (
         SELECT 1 FROM public.organizations o
          WHERE o.user_id = u.id
             OR lower(coalesce(o.email, '')) = lower(coalesce(u.email, ''))
       )
  LOOP
    v_name := coalesce(nullif(trim(v_u.raw_user_meta_data->>'org_name'), ''), nullif(trim(v_u.raw_user_meta_data->>'name'), ''), 'Organisation');
    v_phone := nullif(trim(v_u.raw_user_meta_data->>'phone'), '');

    v_services := ARRAY[]::text[];
    IF jsonb_typeof(v_u.raw_user_meta_data->'services') = 'array' THEN
      FOR v_elem IN SELECT jsonb_array_elements_text(v_u.raw_user_meta_data->'services') LOOP
        IF v_elem IS NOT NULL AND trim(v_elem) <> '' THEN
          v_services := array_append(v_services, trim(v_elem));
        END IF;
      END LOOP;
    END IF;

    v_org_id := 'org-' || encode(gen_random_bytes(6), 'hex');
    v_inserted_org_id := NULL;

    INSERT INTO public.organizations (
      id, user_id, name, description, services, specialization,
      location, address, phone, email, website, verification_status,
      verification_source, source_note, created_at, updated_at
    ) VALUES (
      v_org_id,
      v_u.id,
      v_name,
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'description'), ''), 'Organisation application backfilled from signup.'),
      v_services,
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'specialization'), ''), 'Civil Society & Legal Aid'),
      coalesce(nullif(trim(v_u.raw_user_meta_data->>'location'), ''), 'Lagos'),
      nullif(trim(v_u.raw_user_meta_data->>'address'), ''),
      v_phone,
      v_u.email,
      nullif(trim(v_u.raw_user_meta_data->>'website'), ''),
      'pending',
      nullif(trim(v_u.raw_user_meta_data->>'verification_source'), ''),
      'Backfilled from stranded signup metadata',
      coalesce(v_u.created_at, now()),
      now()
    )
    ON CONFLICT (id) DO NOTHING
    RETURNING id INTO v_inserted_org_id;

    IF v_inserted_org_id IS NOT NULL THEN
      INSERT INTO public.organization_members (org_id, user_id, role)
      VALUES (v_inserted_org_id, v_u.id, 'owner')
      ON CONFLICT (org_id, user_id) DO NOTHING;

      INSERT INTO public.audit_logs (actor, action, entity, entity_id, meta)
      VALUES (
        v_u.id,
        'backfill_stranded_application',
        'organizations',
        v_inserted_org_id,
        jsonb_build_object('email', v_u.email, 'source', 'auth.users.raw_user_meta_data')
      );
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- Verification queries (run manually after applying):
-- ============================================================================
-- SELECT verification_status, count(*) FROM public.professionals GROUP BY 1 ORDER BY 1;
-- SELECT verification_status, count(*) FROM public.organizations GROUP BY 1 ORDER BY 1;
-- SELECT count(*) AS stranded_pros FROM auth.users u
--  WHERE lower(coalesce(u.raw_user_meta_data->>'path','')) = 'professional'
--    AND NOT EXISTS (SELECT 1 FROM public.professionals p WHERE p.user_id = u.id);
-- SELECT id, name, verification_status, created_at FROM public.professionals WHERE user_id IS NULL;
