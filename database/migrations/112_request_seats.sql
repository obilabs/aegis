-- 112_request_seats.sql
--
-- Requests give seats (Requesting, core part).
--
-- 1. service_requests records the seat IT gave for the request:
--      license_id     the license the seat is on (service_licenses, ON DELETE
--                     RESTRICT: a license that seats were given from by a
--                     request is not deleted from under it)
--      seat_given_at  when
--      seat_given_by  who (users, ON DELETE RESTRICT, like every reference to
--                     a person)
--    The seat itself is a license_holder link (migration 111); seats used and
--    seats free are always counted from those links, never stored.
--
-- 2. The item_links audit trigger also records a reason when the caller gives
--    one (transaction setting aegis.actor_reason, set by lib/item-links.ts),
--    for example "released at offboarding" when a person's seats are given
--    back as their contact is deleted or their account is disabled.
--
-- Wrapped in one transaction (skipped when the database tests set
-- item_links_outer_txn). Every step can run again on a database that already
-- has it.

\set ON_ERROR_STOP on

\if :{?item_links_outer_txn}
\else
BEGIN;
\endif

-- ---------------------------------------------------------------------------
-- 1. service_requests: the seat given.
-- ---------------------------------------------------------------------------

ALTER TABLE public.service_requests
  ADD COLUMN IF NOT EXISTS license_id uuid,
  ADD COLUMN IF NOT EXISTS seat_given_at timestamp with time zone,
  ADD COLUMN IF NOT EXISTS seat_given_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.service_requests'::regclass
                    AND conname = 'service_requests_license_id_fkey') THEN
    ALTER TABLE public.service_requests
      ADD CONSTRAINT service_requests_license_id_fkey
      FOREIGN KEY (license_id) REFERENCES public.service_licenses(id) ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.service_requests'::regclass
                    AND conname = 'service_requests_seat_given_by_fkey') THEN
    ALTER TABLE public.service_requests
      ADD CONSTRAINT service_requests_seat_given_by_fkey
      FOREIGN KEY (seat_given_by) REFERENCES public.users(id) ON DELETE RESTRICT;
  END IF;
  -- A seat given has a license, a time and a person, or none of them.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.service_requests'::regclass
                    AND conname = 'service_requests_seat_given_check') THEN
    ALTER TABLE public.service_requests
      ADD CONSTRAINT service_requests_seat_given_check
      CHECK ((license_id IS NULL AND seat_given_at IS NULL AND seat_given_by IS NULL)
          OR (license_id IS NOT NULL AND seat_given_at IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_service_requests_license_id
  ON public.service_requests (license_id) WHERE license_id IS NOT NULL;

COMMENT ON COLUMN public.service_requests.license_id IS
  'The license IT gave a seat on for this request (migration 112). The seat is a license_holder link.';

-- ---------------------------------------------------------------------------
-- 2. The link audit records a reason when one is given.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.item_links_audit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_row     public.item_links;
  v_actor   text := NULLIF(current_setting('aegis.actor_user_id', true), '');
  v_user_id uuid;
  v_email   text;
  v_name    text;
  v_ip      text := NULLIF(current_setting('aegis.actor_ip', true), '');
  v_reason  text := NULLIF(left(current_setting('aegis.actor_reason', true), 255), '');
  v_extra   jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN v_row := NEW; ELSE v_row := OLD; END IF;

  IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT u.id, u.email INTO v_user_id, v_email FROM public.users u WHERE u.id = v_actor::uuid;
    IF v_email IS NOT NULL THEN
      SELECT ba.name INTO v_name FROM public."user" ba WHERE ba.email = v_email LIMIT 1;
    END IF;
  END IF;

  v_extra := CASE WHEN v_reason IS NULL THEN NULL ELSE jsonb_build_object('reason', v_reason) END;

  INSERT INTO public.audit_log (
    organization_id, actor_type, user_id, actor_email, actor_name, actor_ip,
    action, action_category, entity_type, entity_id, entity_name,
    old_values, new_values, success)
  VALUES (
    v_row.organization_id,
    CASE WHEN v_user_id IS NULL THEN 'system' ELSE 'user' END,
    v_user_id, v_email, COALESCE(v_name, v_email), left(v_ip, 45),
    CASE WHEN TG_OP = 'INSERT' THEN 'item_link_added' ELSE 'item_link_removed' END,
    CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'delete' END,
    'item_link', v_row.id,
    left(v_row.a_type || ' ' || v_row.a_id || ' <-> ' || v_row.b_type || ' ' || v_row.b_id, 255),
    CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(v_row) END,
    CASE WHEN TG_OP = 'INSERT' THEN to_jsonb(v_row) || COALESCE(v_extra, '{}'::jsonb) ELSE v_extra END,
    true);
  RETURN NULL;
END;
$$;

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
