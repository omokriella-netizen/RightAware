-- ============================================================================
-- RightAware Security, RLS, Trigger, Function & Storage Hardening
-- Migration: supabase/migrations/20261216_security_and_rls_hardening.sql
--
-- Grounded in live production inspection (pg_policies, pg_proc, pg_triggers,
-- storage.buckets). Idempotent and forward-only.
-- Does NOT touch Supabase-managed rls_auto_enable().
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. Confirmed-Email Helper & Base Role Helpers (search_path hygiene)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.ra_confirmed_email()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT lower(u.email)
    FROM auth.users u
   WHERE u.id = auth.uid()
     AND u.email_confirmed_at IS NOT NULL
     AND u.email IS NOT NULL
     AND trim(u.email) <> '';
$$;

CREATE OR REPLACE FUNCTION public.ra_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.user_roles
     WHERE user_id = auth.uid()
       AND role = 'admin'
  );
$$;

CREATE OR REPLACE FUNCTION public.ra_has_role(r text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.user_roles
     WHERE user_id = auth.uid()
       AND role = r
  );
$$;

CREATE OR REPLACE FUNCTION public.ra_my_roles()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(array_agg(r.role), '{}'::text[])
    FROM public.user_roles r
   WHERE r.user_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.ra_touch_updated()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 2. RLS Policy Hardening (verified against live pg_policies)
-- ----------------------------------------------------------------------------

-- 2a. consultations: drop permissive/duplicate policies, pin requester/pro/admin paths
DROP POLICY IF EXISTS cons_requester_insert ON public.consultations;
DROP POLICY IF EXISTS own_cons_ins ON public.consultations;
DROP POLICY IF EXISTS admin_cons_read ON public.consultations;
DROP POLICY IF EXISTS admin_read_consultations ON public.consultations;
DROP POLICY IF EXISTS own_cons_sel ON public.consultations;
DROP POLICY IF EXISTS cons_requester_read ON public.consultations;
DROP POLICY IF EXISTS cons_professional_read ON public.consultations;
DROP POLICY IF EXISTS pro_read_consultations ON public.consultations;

CREATE POLICY admin_cons_read ON public.consultations
  FOR SELECT TO authenticated
  USING ((SELECT public.ra_is_admin()));

CREATE POLICY own_cons_sel ON public.consultations
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY cons_professional_read ON public.consultations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.professionals p
       WHERE p.id = consultations.professional_id
         AND p.user_id = (SELECT auth.uid())
         AND p.verification_status = 'verified'
         AND p.is_demo = false
    )
  );

CREATE POLICY own_cons_ins ON public.consultations
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND status = 'requested'
    AND payment_reference IS NULL
    AND EXISTS (
      SELECT 1
        FROM public.professionals p
       WHERE p.id = consultations.professional_id
         AND p.verification_status = 'verified'
         AND p.is_demo = false
    )
  );

-- 2b. organizations: admin-only edit_orgs, confirmed-email own_orgs & apply_orgs
DROP POLICY IF EXISTS edit_orgs ON public.organizations;
CREATE POLICY edit_orgs ON public.organizations
  FOR ALL TO authenticated
  USING ((SELECT public.ra_is_admin()))
  WITH CHECK ((SELECT public.ra_is_admin()));

DROP POLICY IF EXISTS apply_orgs ON public.organizations;
CREATE POLICY apply_orgs ON public.organizations
  FOR INSERT TO authenticated
  WITH CHECK (
    verification_status = 'pending'
    AND verified_at IS NULL
    AND verification_source IS NULL
    AND email IS NOT NULL
    AND lower(email) = public.ra_confirmed_email()
  );

DROP POLICY IF EXISTS own_orgs ON public.organizations;
CREATE POLICY own_orgs ON public.organizations
  FOR SELECT TO authenticated
  USING (
    verification_status IN ('pending', 'unverified', 'rejected', 'verified')
    AND email IS NOT NULL
    AND lower(email) = public.ra_confirmed_email()
  );

-- 2c. professionals: admin-only edit_profs, tighten apply_profs against forged trust fields
DROP POLICY IF EXISTS edit_profs ON public.professionals;
CREATE POLICY edit_profs ON public.professionals
  FOR ALL TO authenticated
  USING ((SELECT public.ra_is_admin()))
  WITH CHECK ((SELECT public.ra_is_admin()));

DROP POLICY IF EXISTS apply_profs ON public.professionals;
CREATE POLICY apply_profs ON public.professionals
  FOR INSERT TO authenticated
  WITH CHECK (
    (SELECT auth.uid()) = user_id
    AND verification_status IN ('pending', 'unverified')
    AND is_demo = false
    AND COALESCE(rating_avg, 0) = 0
    AND COALESCE(ratings_count, 0) = 0
    AND verified_at IS NULL
    AND verification_source IS NULL
  );

-- 2d. contact_messages: pin public inserts to status = 'new'
DROP POLICY IF EXISTS anyone_contact ON public.contact_messages;
CREATE POLICY anyone_contact ON public.contact_messages
  FOR INSERT TO anon, authenticated
  WITH CHECK (status = 'new');

-- 2e. legal_documents: restrict public reads to verified documents while preserving editor/admin read
DROP POLICY IF EXISTS pub_read_docs ON public.legal_documents;
CREATE POLICY pub_read_docs ON public.legal_documents
  FOR SELECT TO anon, authenticated
  USING (verification_status = 'verified');

DROP POLICY IF EXISTS edit_docs ON public.legal_documents;
CREATE POLICY edit_docs ON public.legal_documents
  FOR ALL TO authenticated
  USING ((SELECT public.ra_has_role('editor')) OR (SELECT public.ra_is_admin()))
  WITH CHECK ((SELECT public.ra_has_role('editor')) OR (SELECT public.ra_is_admin()));

-- 2f. professional_specializations: restrict public reads to verified non-demo pros;
--     preserve owner, editor, and admin SELECT (required by admin.html:678)
DROP POLICY IF EXISTS pub_read_specs ON public.professional_specializations;
CREATE POLICY pub_read_specs ON public.professional_specializations
  FOR SELECT TO anon, authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.professionals p
       WHERE p.id = professional_specializations.professional_id
         AND p.verification_status = 'verified'
         AND p.is_demo = false
    )
  );

DROP POLICY IF EXISTS own_specs_select ON public.professional_specializations;
CREATE POLICY own_specs_select ON public.professional_specializations
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
        FROM public.professionals p
       WHERE p.id = professional_specializations.professional_id
         AND p.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS staff_read_specs ON public.professional_specializations;
CREATE POLICY staff_read_specs ON public.professional_specializations
  FOR SELECT TO authenticated
  USING ((SELECT public.ra_is_admin()) OR (SELECT public.ra_has_role('editor')));

DROP POLICY IF EXISTS admin_manage_specs ON public.professional_specializations;
CREATE POLICY admin_manage_specs ON public.professional_specializations
  FOR ALL TO authenticated
  USING ((SELECT public.ra_is_admin()))
  WITH CHECK ((SELECT public.ra_is_admin()));

-- 2g. notifications: remove FOR ALL client INSERT privilege; allow own SELECT, DELETE, UPDATE(read)
DROP POLICY IF EXISTS own_notif ON public.notifications;
DROP POLICY IF EXISTS own_notif_select ON public.notifications;
DROP POLICY IF EXISTS own_notif_update ON public.notifications;
DROP POLICY IF EXISTS own_notif_delete ON public.notifications;

CREATE POLICY own_notif_select ON public.notifications
  FOR SELECT TO authenticated
  USING ((SELECT auth.uid()) = user_id);

CREATE POLICY own_notif_update ON public.notifications
  FOR UPDATE TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

CREATE POLICY own_notif_delete ON public.notifications
  FOR DELETE TO authenticated
  USING ((SELECT auth.uid()) = user_id);

REVOKE ALL ON TABLE public.notifications FROM anon;
REVOKE INSERT, UPDATE ON TABLE public.notifications FROM authenticated;
GRANT SELECT, DELETE ON TABLE public.notifications TO authenticated;
GRANT UPDATE (read) ON TABLE public.notifications TO authenticated;

-- 2h. storage.objects & storage.buckets: anti-traversal guards + size/MIME limits on all 7 live buckets
DROP POLICY IF EXISTS own_photo_folder_insert ON storage.objects;
CREATE POLICY own_photo_folder_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id IN ('pro-photos', 'org-logos')
    AND position('..' IN name) = 0
    AND position('\' IN name) = 0
    AND left(name, 1) <> '/'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND lower(name) ~ '\.(jpg|jpeg|png|webp|gif)$'
  );

DROP POLICY IF EXISTS own_photo_folder_update ON storage.objects;
CREATE POLICY own_photo_folder_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id IN ('pro-photos', 'org-logos')
    AND position('..' IN name) = 0
    AND position('\' IN name) = 0
    AND left(name, 1) <> '/'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  )
  WITH CHECK (
    bucket_id IN ('pro-photos', 'org-logos')
    AND position('..' IN name) = 0
    AND position('\' IN name) = 0
    AND left(name, 1) <> '/'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND lower(name) ~ '\.(jpg|jpeg|png|webp|gif)$'
  );

DROP POLICY IF EXISTS own_photo_folder_delete ON storage.objects;
CREATE POLICY own_photo_folder_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id IN ('pro-photos', 'org-logos')
    AND position('..' IN name) = 0
    AND position('\' IN name) = 0
    AND left(name, 1) <> '/'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

UPDATE storage.buckets
   SET file_size_limit = 5242880,
       allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']
 WHERE id IN ('pro-photos', 'org-logos', 'thumbs');

UPDATE storage.buckets
   SET file_size_limit = 15728640,
       allowed_mime_types = ARRAY['audio/mpeg', 'audio/mp3', 'audio/wav', 'audio/ogg', 'audio/webm', 'audio/mp4']
 WHERE id = 'legal-audio-assets';

UPDATE storage.buckets
   SET file_size_limit = 26214400,
       allowed_mime_types = ARRAY['application/pdf']
 WHERE id = 'legal-docs';

UPDATE storage.buckets
   SET file_size_limit = 52428800,
       allowed_mime_types = ARRAY['video/mp4', 'video/webm', 'video/quicktime']
 WHERE id = 'videos';

UPDATE storage.buckets
   SET file_size_limit = 10485760,
       allowed_mime_types = ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
 WHERE id = 'RightAware';

-- ----------------------------------------------------------------------------
-- 3. Live Functions, Triggers & Fencing Tokens
-- ----------------------------------------------------------------------------

-- 3a. TTS lease fencing token (prevents split-brain overwrites on reclaim)
ALTER TABLE public.tts_audio_cache
  ADD COLUMN IF NOT EXISTS lease_token uuid;

CREATE INDEX IF NOT EXISTS idx_tts_cache_hash_lease
  ON public.tts_audio_cache (content_hash, lease_token);

CREATE OR REPLACE FUNCTION public.acquire_tts_lease(
  p_hash text,
  p_lang supported_nigerian_language,
  p_provider text,
  p_lease_seconds integer DEFAULT 20
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_lease_token uuid := gen_random_uuid();
  v_secs integer := GREATEST(5, LEAST(COALESCE(p_lease_seconds, 20), 120));
  v_claimed uuid;
BEGIN
  INSERT INTO public.tts_audio_cache (
    content_hash,
    language,
    provider,
    status,
    lease_token,
    lease_expires_at,
    updated_at
  )
  VALUES (
    p_hash,
    p_lang,
    p_provider,
    'pending',
    v_lease_token,
    now() + make_interval(secs => v_secs),
    now()
  )
  ON CONFLICT (content_hash) DO UPDATE
    SET
      status = 'pending',
      provider = p_provider,
      lease_token = v_lease_token,
      lease_expires_at = now() + make_interval(secs => v_secs),
      updated_at = now(),
      error_message = NULL
    WHERE
      public.tts_audio_cache.status = 'failed'
      OR (public.tts_audio_cache.status = 'pending' AND public.tts_audio_cache.lease_expires_at < now())
  RETURNING lease_token INTO v_claimed;

  RETURN v_claimed;
END;
$$;

-- 3b. Warmup lease deadlock recovery (preserve exact 2-arg signature)
CREATE OR REPLACE FUNCTION public.try_claim_warmup_lease(
  p_provider text,
  p_cooldown_minutes integer DEFAULT 8
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_claimed boolean := false;
  v_cooldown_mins integer := GREATEST(1, COALESCE(p_cooldown_minutes, 8));
BEGIN
  UPDATE public.provider_warmup_leases
     SET is_warming = true,
         last_warmed_at = now()
   WHERE provider = p_provider
     AND (
       (is_warming = false AND last_warmed_at < now() - make_interval(mins => v_cooldown_mins))
       OR (is_warming = true AND last_warmed_at < now() - interval '2 minutes')
     )
  RETURNING true INTO v_claimed;

  RETURN COALESCE(v_claimed, false);
END;
$$;

-- 3c. Stale translation invalidation trigger: SECURITY DEFINER + locked search_path
CREATE OR REPLACE FUNCTION public.fn_invalidate_stale_guide_translations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (OLD.content_en IS DISTINCT FROM NEW.content_en)
     OR (OLD.statutory_citations IS DISTINCT FROM NEW.statutory_citations) THEN

    NEW.version := OLD.version + 1;
    NEW.updated_at := now();

    UPDATE public.rights_guide_translations
       SET verification_status = 'draft',
           legal_review_notes = COALESCE(legal_review_notes, '') ||
             E'\n[AUTO-INVALIDATED ' || to_char(now(), 'YYYY-MM-DD HH24:MI:SS UTC') ||
             ']: English source content updated from v' || OLD.version ||
             ' to v' || NEW.version || '. Mandatory lawyer re-verification required.',
           updated_at = now()
     WHERE guide_id = OLD.id
       AND verification_status = 'lawyer_verified';
  END IF;

  RETURN NEW;
END;
$$;

-- 3d. Deduplicate consultation status notification triggers & reconcile respond RPC
DROP TRIGGER IF EXISTS t_consultation_status_notification ON public.consultations;
DROP FUNCTION IF EXISTS public.ra_notify_consultation_status();

CREATE OR REPLACE FUNCTION public.ra_notif_on_consultation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_name text;
BEGIN
  IF NEW.user_id IS NOT NULL
     AND NEW.status IS DISTINCT FROM OLD.status
     AND NEW.status IN ('accepted', 'declined') THEN
    SELECT p.name
      INTO v_name
      FROM public.professionals p
     WHERE p.id = NEW.professional_id
     LIMIT 1;
    v_name := COALESCE(NULLIF(trim(v_name), ''), 'The professional');
    INSERT INTO public.notifications (user_id, title, body)
    VALUES (
      NEW.user_id,
      CASE WHEN NEW.status = 'accepted'
           THEN 'Consultation request accepted'
           ELSE 'Consultation request declined' END,
      CASE WHEN NEW.status = 'accepted'
           THEN v_name || ' accepted your consultation request. Open My Account to see the current status.'
           ELSE v_name || ' declined your consultation request. Open My Account to see the current status.'
      END
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notification trigger (consultations): %', sqlerrm;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notif_consultation ON public.consultations;
CREATE TRIGGER trg_notif_consultation
  AFTER UPDATE OF status ON public.consultations
  FOR EACH ROW
  EXECUTE FUNCTION public.ra_notif_on_consultation();

-- Active frontend caller uses ra_consult_respond (professional.html:897); add audit logging & drop unused duplicate
CREATE OR REPLACE FUNCTION public.ra_consult_respond(p_id uuid, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.consultations%rowtype;
  v_owns boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'sign in required';
  END IF;
  IF p_status NOT IN ('accepted', 'declined') THEN
    RAISE EXCEPTION 'status must be accepted or declined (V1 lifecycle: requested -> accepted | declined)';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.professionals p
     WHERE p.user_id = auth.uid()
       AND p.verification_status = 'verified'
       AND p.is_demo = false
  ) INTO v_owns;
  IF NOT v_owns THEN
    RAISE EXCEPTION 'only a verified professional can decide consultation requests';
  END IF;

  SELECT * INTO v_row FROM public.consultations WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'consultation not found or not addressed to your professional record';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM public.professionals p
     WHERE p.id = v_row.professional_id
       AND p.user_id = auth.uid()
       AND p.verification_status = 'verified'
       AND p.is_demo = false
  ) INTO v_owns;
  IF NOT v_owns THEN
    RAISE EXCEPTION 'consultation not found or not addressed to your professional record';
  END IF;

  IF v_row.status IS DISTINCT FROM 'requested' THEN
    RAISE EXCEPTION 'this request has already been decided (status: %)', v_row.status;
  END IF;

  UPDATE public.consultations
     SET status = p_status
   WHERE id = p_id
     AND status = 'requested'
   RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'this request was decided while you were deciding it — reload and read the current status';
  END IF;

  INSERT INTO public.audit_logs (actor, action, entity, entity_id, meta)
  VALUES (
    auth.uid(),
    'consultation_' || p_status,
    'consultations',
    v_row.id::text,
    jsonb_build_object(
      'user_id', v_row.user_id,
      'professional_id', v_row.professional_id,
      'status', v_row.status
    )
  );

  RETURN to_jsonb(v_row);
END;
$$;

DROP FUNCTION IF EXISTS public.ra_respond_consultation(uuid, text);

-- 3e. Workspace self-edit, notification, approval, and revoke RPCs
CREATE OR REPLACE FUNCTION public.ra_update_own_professional(
  p_id text,
  p_name text,
  p_photo_path text,
  p_qualification text,
  p_experience_yrs text,
  p_location text,
  p_languages text[],
  p_bio text,
  p_consultation_options text[],
  p_fee_note text,
  p_availability text,
  p_specs text[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_old_photo text;
  v_status text;
  v_is_demo boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in';
  END IF;
  IF COALESCE(trim(COALESCE(p_name, '')), '') = '' THEN
    RAISE EXCEPTION 'name is required';
  END IF;

  SELECT photo_path, verification_status, is_demo
    INTO v_old_photo, v_status, v_is_demo
    FROM public.professionals
   WHERE id = p_id
     AND user_id = v_uid
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not your row';
  END IF;
  IF v_status IS DISTINCT FROM 'verified' OR v_is_demo IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'only a verified non-demo professional profile can be edited here';
  END IF;

  -- Backward-compatible with legacy flat photo_path (e.g. '1000423606.jpg') when unchanged;
  -- enforce caller folder + anti-traversal + image extension on any changed path.
  IF p_photo_path IS DISTINCT FROM v_old_photo THEN
    IF p_photo_path IS NULL
       OR position('..' IN p_photo_path) > 0
       OR position('\' IN p_photo_path) > 0
       OR left(p_photo_path, length(v_uid::text) + 1) <> v_uid::text || '/'
       OR lower(p_photo_path) !~ '\.(jpg|jpeg|png|webp|gif)$' THEN
      RAISE EXCEPTION 'photo path must come from your own uploads';
    END IF;
  END IF;

  UPDATE public.professionals
     SET name                 = trim(p_name),
         photo_path           = p_photo_path,
         qualification        = p_qualification,
         experience_yrs       = p_experience_yrs,
         location             = p_location,
         languages            = COALESCE(p_languages, '{}'::text[]),
         bio                  = p_bio,
         consultation_options = COALESCE(p_consultation_options, '{}'::text[]),
         fee_note             = p_fee_note,
         availability         = p_availability,
         updated_at           = now()
   WHERE id = p_id
     AND user_id = v_uid;

  DELETE FROM public.professional_specializations
   WHERE professional_id = p_id;

  INSERT INTO public.professional_specializations (professional_id, specialization)
  SELECT p_id, trim(s)
    FROM unnest(COALESCE(p_specs, '{}'::text[])) AS t(s)
   WHERE trim(s) <> ''
  ON CONFLICT DO NOTHING;

  RETURN (SELECT to_jsonb(p) FROM public.professionals p WHERE p.id = p_id);
END;
$$;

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
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_email text := public.ra_confirmed_email();
  v_old_logo text;
  v_status text;
  v_web text := NULLIF(trim(COALESCE(p_website, '')), '');
BEGIN
  IF v_uid IS NULL OR v_email IS NULL THEN
    RAISE EXCEPTION 'confirmed sign in required';
  END IF;
  IF COALESCE(trim(COALESCE(p_name, '')), '') = '' THEN
    RAISE EXCEPTION 'name is required';
  END IF;
  IF v_web IS NOT NULL AND v_web !~* '^https?://' THEN
    RAISE EXCEPTION 'website must begin with http:// or https://';
  END IF;

  SELECT logo_path, verification_status
    INTO v_old_logo, v_status
    FROM public.organizations
   WHERE id = p_id
     AND email IS NOT NULL
     AND lower(email) = v_email
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not your row';
  END IF;
  IF v_status IS DISTINCT FROM 'verified' THEN
    RAISE EXCEPTION 'only a verified organization profile can be edited here';
  END IF;

  IF p_logo_path IS DISTINCT FROM v_old_logo THEN
    IF p_logo_path IS NULL
       OR position('..' IN p_logo_path) > 0
       OR position('\' IN p_logo_path) > 0
       OR left(p_logo_path, length(v_uid::text) + 1) <> v_uid::text || '/'
       OR lower(p_logo_path) !~ '\.(jpg|jpeg|png|webp|gif)$' THEN
      RAISE EXCEPTION 'logo path must come from your own uploads';
    END IF;
  END IF;

  UPDATE public.organizations
     SET name           = trim(p_name),
         logo_path      = p_logo_path,
         description    = p_description,
         services       = COALESCE(p_services, '{}'::text[]),
         specialization = p_specialization,
         location       = p_location,
         address        = p_address,
         phone          = p_phone,
         website        = v_web,
         updated_at     = now()
   WHERE id = p_id
     AND email IS NOT NULL
     AND lower(email) = v_email;

  RETURN (SELECT to_jsonb(o) FROM public.organizations o WHERE o.id = p_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.ra_notif_on_organization()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := NULL;
  v_name text := COALESCE(NEW.name, 'this application');
  v_old text := NULL;
  v_new text := NEW.verification_status;
  v_admin uuid;
BEGIN
  IF NEW.email IS NOT NULL AND COALESCE(trim(NEW.email), '') <> '' THEN
    SELECT u.id
      INTO v_uid
      FROM auth.users u
     WHERE lower(u.email) = lower(trim(NEW.email))
       AND u.email_confirmed_at IS NOT NULL
     LIMIT 1;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF v_new = 'pending' THEN
      IF v_uid IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, title, body)
        VALUES (
          v_uid,
          'Application received',
          'Your organization application — ' || v_name || ' — was submitted and is pending review. The decision will appear on this page and in My Account.'
        );
      END IF;
      IF NOT public.ra_is_admin() THEN
        FOR v_admin IN SELECT user_id FROM public.user_roles WHERE role = 'admin' LOOP
          INSERT INTO public.notifications (user_id, title, body)
          VALUES (
            v_admin,
            'New organization application',
            v_name || ' is pending review in the admin dashboard.'
          );
        END LOOP;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  v_old := OLD.verification_status;
  IF v_old IS DISTINCT FROM v_new AND v_uid IS NOT NULL THEN
    IF v_new = 'verified' THEN
      INSERT INTO public.notifications (user_id, title, body)
      VALUES (
        v_uid,
        'Application approved',
        v_name || ' is now verified and visible in the public directory. The workspace link is on your My Account page.'
      );
    ELSIF v_new IN ('rejected', 'unverified') THEN
      INSERT INTO public.notifications (user_id, title, body)
      VALUES (
        v_uid,
        'Application not approved',
        'An administrator reviewed ' || v_name || ' and did not approve the listing. Your record stays private. Contact RightAware through the contact page if you need clarification.'
      );
    ELSIF v_new = 'pending' THEN
      INSERT INTO public.notifications (user_id, title, body)
      VALUES (
        v_uid,
        'Back under review',
        v_name || ' was reopened by an administrator and is pending review again.'
      );
    END IF;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notification trigger (organizations): %', sqlerrm;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.ra_notif_on_professional()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_name text := COALESCE(NEW.name, 'this application');
  v_old text := NULL;
  v_new text := NEW.verification_status;
  v_admin uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_demo THEN RETURN NEW; END IF;
    IF v_new = 'pending' THEN
      IF NEW.user_id IS NOT NULL THEN
        INSERT INTO public.notifications (user_id, title, body)
        VALUES (
          NEW.user_id,
          'Application received',
          'Your professional application — ' || v_name || ' — was submitted and is pending review. The decision will appear on this page and in My Account.'
        );
      END IF;
      IF NOT public.ra_is_admin() THEN
        FOR v_admin IN SELECT user_id FROM public.user_roles WHERE role = 'admin' LOOP
          INSERT INTO public.notifications (user_id, title, body)
          VALUES (
            v_admin,
            'New professional application',
            v_name || ' is pending review in the admin dashboard.'
          );
        END LOOP;
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  v_old := OLD.verification_status;
  IF v_old IS DISTINCT FROM v_new AND NEW.user_id IS NOT NULL THEN
    IF v_new = 'verified' THEN
      INSERT INTO public.notifications (user_id, title, body)
      VALUES (
        NEW.user_id,
        'Application approved',
        v_name || ' is now verified and visible in the public directory as a legal professional. The workspace link is on your My Account page.'
      );
    ELSIF v_new IN ('rejected', 'unverified') THEN
      INSERT INTO public.notifications (user_id, title, body)
      VALUES (
        NEW.user_id,
        'Application not approved',
        'An administrator reviewed ' || v_name || ' and did not approve the listing. Your record stays private. Contact RightAware through the contact page if you need clarification.'
      );
    ELSIF v_new = 'pending' THEN
      INSERT INTO public.notifications (user_id, title, body)
      VALUES (
        NEW.user_id,
        'Back under review',
        v_name || ' was reopened by an administrator and is pending review again.'
      );
    END IF;
  END IF;

  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notification trigger (professionals): %', sqlerrm;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.ra_approve_professional(p_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid;
BEGIN
  IF NOT public.ra_is_admin() THEN
    RAISE EXCEPTION 'admins only';
  END IF;

  UPDATE public.professionals
     SET verification_status = 'verified',
         verified_at = now(),
         verification_source = 'rightaware-admin-approval',
         rating_avg = COALESCE((
           SELECT round(avg(r.rating)::numeric, 2)
             FROM public.professional_reviews r
            WHERE r.professional_id = p_id
              AND r.status = 'published'
         ), 0),
         ratings_count = COALESCE((
           SELECT count(*)::int
             FROM public.professional_reviews r
            WHERE r.professional_id = p_id
              AND r.status = 'published'
         ), 0)
   WHERE id = p_id
   RETURNING user_id INTO v_uid;

  IF v_uid IS NOT NULL THEN
    INSERT INTO public.user_roles (user_id, role)
    VALUES (v_uid, 'professional')
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.ra_approve_organization(p_id text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT public.ra_is_admin() THEN
    RAISE EXCEPTION 'admins only';
  END IF;

  UPDATE public.organizations
     SET verification_status = 'verified',
         verified_at = now(),
         verification_source = 'rightaware-admin-approval'
   WHERE id = p_id;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.ra_revoke_professional(p_id text, p_state text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid;
BEGIN
  IF NOT public.ra_is_admin() THEN
    RAISE EXCEPTION 'admins only';
  END IF;
  IF p_state IS NULL OR p_state NOT IN ('rejected', 'pending') THEN
    RAISE EXCEPTION 'p_state must be rejected or pending';
  END IF;

  UPDATE public.professionals
     SET verification_status = p_state,
         verified_at = NULL
   WHERE id = p_id
   RETURNING user_id INTO v_uid;

  IF v_uid IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM public.professionals p
     WHERE p.user_id = v_uid
       AND p.verification_status = 'verified'
       AND p.is_demo = false
  ) THEN
    DELETE FROM public.user_roles
     WHERE user_id = v_uid
       AND role = 'professional';
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.notify_contact_email_via_resend()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, net, pg_temp
AS $$
DECLARE
  v_secret text := NULL;
  v_headers jsonb := '{"Content-Type":"application/json"}'::jsonb;
BEGIN
  -- Attach shared webhook secret from Supabase Vault once provisioned;
  -- fails open ONLY until contact_webhook_secret is stored so live contact mail keeps flowing.
  BEGIN
    EXECUTE 'SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = $1 LIMIT 1'
       INTO v_secret
      USING 'contact_webhook_secret';
  EXCEPTION WHEN OTHERS THEN
    v_secret := NULL;
  END;

  IF v_secret IS NOT NULL AND trim(v_secret) <> '' THEN
    v_headers := v_headers || jsonb_build_object('x-webhook-secret', trim(v_secret));
  END IF;

  PERFORM net.http_post(
    url := 'https://mfipmwfzkmipaevgshye.supabase.co/functions/v1/send-contact-email',
    body := jsonb_build_object(
      'name', NEW.name,
      'email', NEW.email,
      'topic', COALESCE(NEW.topic, 'General enquiry'),
      'message', NEW.message,
      'website', ''
    ),
    headers := v_headers,
    timeout_milliseconds := 5000
  );

  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 4. Guest AI Quotas Table & RPCs (required by api/ai/chat.js; absent in prod)
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.guest_ai_quotas (
  guest_id uuid PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 1,
  ip_subnet cidr,
  window_started_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.guest_ai_quotas
  ADD COLUMN IF NOT EXISTS window_started_at timestamptz NOT NULL DEFAULT timezone('utc'::text, now());

CREATE INDEX IF NOT EXISTS idx_guest_quotas_subnet_window
  ON public.guest_ai_quotas (ip_subnet, updated_at);

ALTER TABLE public.guest_ai_quotas ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.guest_ai_quotas FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.guest_ai_quotas TO service_role;

DROP POLICY IF EXISTS guest_quotas_service_only ON public.guest_ai_quotas;
CREATE POLICY guest_quotas_service_only ON public.guest_ai_quotas
  FOR ALL TO service_role
  USING (true)
  WITH CHECK (true);

CREATE OR REPLACE FUNCTION public.increment_guest_quota(
  p_guest_id uuid,
  p_ip_subnet cidr DEFAULT NULL
)
RETURNS TABLE(allowed boolean, current_attempts integer, status_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := timezone('utc'::text, now());
  v_attempts integer;
  v_subnet_burst bigint;
BEGIN
  IF p_ip_subnet IS NOT NULL THEN
    SELECT count(*)
      INTO v_subnet_burst
      FROM public.guest_ai_quotas
     WHERE ip_subnet = p_ip_subnet
       AND updated_at >= v_now - interval '1 minute';

    IF v_subnet_burst >= 100 THEN
      RETURN QUERY SELECT false, 999, 'subnet_burst_limit'::text;
      RETURN;
    END IF;
  END IF;

  INSERT INTO public.guest_ai_quotas (guest_id, attempts, ip_subnet, window_started_at, updated_at)
  VALUES (p_guest_id, 1, p_ip_subnet, v_now, v_now)
  ON CONFLICT (guest_id) DO UPDATE
    SET attempts = CASE
          WHEN public.guest_ai_quotas.window_started_at < v_now - interval '24 hours' THEN 1
          ELSE public.guest_ai_quotas.attempts + 1
        END,
        ip_subnet = COALESCE(p_ip_subnet, public.guest_ai_quotas.ip_subnet),
        window_started_at = CASE
          WHEN public.guest_ai_quotas.window_started_at < v_now - interval '24 hours' THEN v_now
          ELSE public.guest_ai_quotas.window_started_at
        END,
        updated_at = v_now
    WHERE public.guest_ai_quotas.attempts < 3
       OR public.guest_ai_quotas.window_started_at < v_now - interval '24 hours'
  RETURNING public.guest_ai_quotas.attempts INTO v_attempts;

  IF v_attempts IS NULL THEN
    SELECT g.attempts
      INTO v_attempts
      FROM public.guest_ai_quotas g
     WHERE g.guest_id = p_guest_id;

    RETURN QUERY SELECT false, COALESCE(v_attempts, 3), 'quota_exhausted'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, v_attempts, 'ok'::text;
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_guest_quota(p_guest_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.guest_ai_quotas
     SET attempts = GREATEST(0, attempts - 1),
         updated_at = timezone('utc'::text, now())
   WHERE guest_id = p_guest_id
     AND attempts > 0;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Function EXECUTE Privilege Hygiene
-- ----------------------------------------------------------------------------

-- Internal / Edge / API-only service_role functions
REVOKE ALL ON FUNCTION public.acquire_tts_lease(text, supported_nigerian_language, text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_tts_hit_count(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.try_claim_warmup_lease(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.increment_guest_quota(uuid, cidr) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_guest_quota(uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.acquire_tts_lease(text, supported_nigerian_language, text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_tts_hit_count(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.try_claim_warmup_lease(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.increment_guest_quota(uuid, cidr) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_guest_quota(uuid) TO service_role;

-- Authenticated user / staff RPCs & RLS helpers
REVOKE ALL ON FUNCTION public.ra_my_roles() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_confirmed_email() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_approve_professional(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_approve_organization(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_revoke_professional(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_consult_respond(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_update_own_professional(text,text,text,text,text,text,text[],text,text[],text,text,text[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_update_own_organization(text,text,text,text,text[],text,text,text,text,text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_submit_review(text, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.ra_report_review(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.ra_my_roles() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_confirmed_email() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_approve_professional(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_approve_organization(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_revoke_professional(text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_consult_respond(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_update_own_professional(text,text,text,text,text,text,text[],text,text[],text,text,text[]) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_update_own_organization(text,text,text,text,text[],text,text,text,text,text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_submit_review(text, integer, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.ra_report_review(uuid) TO authenticated, service_role;

-- Trigger functions: not directly callable by clients
REVOKE ALL ON FUNCTION public.fn_invalidate_stale_guide_translations() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ra_notif_on_consultation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ra_notif_on_organization() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ra_notif_on_professional() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ra_audit_review_moderation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ra_recalc_professional_rating() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.notify_contact_email_via_resend() FROM PUBLIC, anon, authenticated;

COMMIT;
