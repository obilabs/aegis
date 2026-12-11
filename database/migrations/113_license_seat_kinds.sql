-- 113_license_seat_kinds.sql
--
-- Licenses: how their seats are counted, and who holds them.
--
-- 1. service_licenses.seat_limit: 'fixed' (seat_count is the number of seats),
--    'unlimited' (no limit; seat_count empty) or 'not_entered' (nobody has
--    entered the number yet; seat_count empty). Until now an empty seat_count
--    meant "not counted", which could be either, so every empty count becomes
--    'not_entered': we do not know it is unlimited. A CHECK keeps the two
--    columns in step: seat_count is set exactly when the limit is fixed. A row
--    written without seat_limit gets it from seat_count, so older writers keep
--    working.
--
-- 2. service_licenses.assigned_to: 'people' (default; a seat is a
--    license_holder link from a contact) or 'devices' (a seat is a
--    device_license link from an asset: Windows, CAD or kiosk software held by
--    a computer). Changing it is refused while the license has holders.
--
-- 3. item_link_check() (109) also checks the device_license role: it joins an
--    asset to a license and nothing else, and a license only takes holders of
--    its kind (license_holder contacts for people, device_license assets for
--    devices).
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
-- 1. seat_limit.
-- ---------------------------------------------------------------------------

ALTER TABLE public.service_licenses ADD COLUMN IF NOT EXISTS seat_limit character varying(20);

UPDATE public.service_licenses
   SET seat_limit = CASE WHEN seat_count IS NULL THEN 'not_entered' ELSE 'fixed' END
 WHERE seat_limit IS NULL;

ALTER TABLE public.service_licenses ALTER COLUMN seat_limit SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.service_licenses'::regclass
                    AND conname = 'service_licenses_seat_limit_check') THEN
    ALTER TABLE public.service_licenses
      ADD CONSTRAINT service_licenses_seat_limit_check
      CHECK (seat_limit IN ('fixed', 'unlimited', 'not_entered'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.service_licenses'::regclass
                    AND conname = 'service_licenses_seat_limit_count_check') THEN
    ALTER TABLE public.service_licenses
      ADD CONSTRAINT service_licenses_seat_limit_count_check
      CHECK ((seat_limit = 'fixed') = (seat_count IS NOT NULL));
  END IF;
END $$;

COMMENT ON COLUMN public.service_licenses.seat_limit IS
  'fixed (seat_count seats), unlimited, or not_entered (nobody entered the number yet). seat_count is set exactly when fixed (migration 113).';
COMMENT ON COLUMN public.service_licenses.seat_count IS
  'The number of seats when seat_limit is fixed; empty otherwise (migration 113).';

-- ---------------------------------------------------------------------------
-- 2. assigned_to.
-- ---------------------------------------------------------------------------

ALTER TABLE public.service_licenses
  ADD COLUMN IF NOT EXISTS assigned_to character varying(10) NOT NULL DEFAULT 'people';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.service_licenses'::regclass
                    AND conname = 'service_licenses_assigned_to_check') THEN
    ALTER TABLE public.service_licenses
      ADD CONSTRAINT service_licenses_assigned_to_check
      CHECK (assigned_to IN ('people', 'devices'));
  END IF;
END $$;

COMMENT ON COLUMN public.service_licenses.assigned_to IS
  'Who holds a seat: people (license_holder links from contacts) or devices (device_license links from assets). Migration 113.';

-- A row written without seat_limit takes it from seat_count; assigned_to
-- cannot change while the license has holders.
CREATE OR REPLACE FUNCTION public.service_licenses_seat_rules()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.seat_limit IS NULL THEN
    NEW.seat_limit := CASE WHEN NEW.seat_count IS NULL THEN 'not_entered' ELSE 'fixed' END;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.assigned_to IS DISTINCT FROM OLD.assigned_to
     AND EXISTS (SELECT 1 FROM public.item_links il
                  WHERE il.organization_id = OLD.organization_id
                    AND il.b_type = 'license' AND il.b_id = OLD.id
                    AND il.role IN ('license_holder', 'device_license')) THEN
    RAISE EXCEPTION 'service_licenses: the license has holders; take back every seat before changing who holds it'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_service_licenses_seat_rules ON public.service_licenses;
CREATE TRIGGER trg_service_licenses_seat_rules
  BEFORE INSERT OR UPDATE ON public.service_licenses
  FOR EACH ROW EXECUTE FUNCTION public.service_licenses_seat_rules();

-- ---------------------------------------------------------------------------
-- 3. Links: device_license, and a license takes holders of its kind.
-- ---------------------------------------------------------------------------

-- 109's check, with the device_license role and the holder kind added. The
-- same rule is in assertRoleFits (lib/item-types.ts) for the device_license
-- pair.
CREATE OR REPLACE FUNCTION public.item_link_check(
  p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid, p_role text,
  OUT problem text, OUT company_id uuid)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  a record;
  b record;
  v_types text[];
  v_a_company uuid;
  v_b_company uuid;
  v_license uuid;
  v_assigned text;
BEGIN
  IF p_a_type IN ('system', 'website') OR p_b_type IN ('system', 'website') THEN
    problem := format('links to a %s are not supported yet (no table for that type)',
                      CASE WHEN p_a_type IN ('system', 'website') THEN p_a_type ELSE p_b_type END);
    RETURN;
  END IF;
  IF p_a_type = p_b_type AND p_a_id = p_b_id THEN
    problem := 'an item cannot be linked to itself';
    RETURN;
  END IF;

  v_types := public.item_link_people_role_types(p_role);
  IF v_types IS NOT NULL
     AND NOT ((p_a_type = 'contact' AND p_b_type = ANY (v_types))
              OR (p_b_type = 'contact' AND p_a_type = ANY (v_types))) THEN
    problem := format('the %s role joins a contact to a %s, not a %s to a %s',
                      p_role, array_to_string(v_types, ' / '), p_a_type, p_b_type);
    RETURN;
  END IF;

  -- A device seat: an asset and a license, nothing else (113).
  IF p_role = 'device_license'
     AND NOT ((p_a_type = 'asset' AND p_b_type = 'license')
              OR (p_b_type = 'asset' AND p_a_type = 'license')) THEN
    problem := format('the device_license role joins an asset to a license, not a %s to a %s', p_a_type, p_b_type);
    RETURN;
  END IF;

  a := public.item_link_end_owner(p_a_type, p_a_id);
  IF NOT a.item_exists THEN problem := format('%s %s does not exist', p_a_type, p_a_id); RETURN; END IF;
  b := public.item_link_end_owner(p_b_type, p_b_id);
  IF NOT b.item_exists THEN problem := format('%s %s does not exist', p_b_type, p_b_id); RETURN; END IF;

  IF p_org IS NULL OR a.org_id IS DISTINCT FROM p_org OR b.org_id IS DISTINCT FROM p_org THEN
    problem := 'both ends must belong to the link''s organization';
    RETURN;
  END IF;

  -- A license takes holders of its kind (113).
  IF p_role IN ('license_holder', 'device_license') THEN
    v_license := CASE WHEN p_a_type = 'license' THEN p_a_id ELSE p_b_id END;
    SELECT l.assigned_to INTO v_assigned FROM public.service_licenses l WHERE l.id = v_license;
    IF p_role = 'license_holder' AND v_assigned = 'devices' THEN
      problem := 'this license is held by devices, not people: give it to an asset from the license page';
      RETURN;
    END IF;
    IF p_role = 'device_license' AND v_assigned IS DISTINCT FROM 'devices' THEN
      problem := 'this license is held by people, not devices: give it to a person from the license page';
      RETURN;
    END IF;
  END IF;

  v_a_company := a.company_id;
  v_b_company := b.company_id;
  -- A vendor's, partner's or the organization's own person may own, know or
  -- look after a client's item; their company is not a client company here.
  IF v_types IS NOT NULL AND p_role <> 'vendor_contact' THEN
    IF p_a_type = 'contact' AND EXISTS (
         SELECT 1 FROM public.companies c
          WHERE c.id = v_a_company AND lower(c.type) IN ('internal', 'vendor', 'partner')) THEN
      v_a_company := NULL;
    END IF;
    IF p_b_type = 'contact' AND EXISTS (
         SELECT 1 FROM public.companies c
          WHERE c.id = v_b_company AND lower(c.type) IN ('internal', 'vendor', 'partner')) THEN
      v_b_company := NULL;
    END IF;
  END IF;

  IF v_a_company IS NOT NULL AND v_b_company IS NOT NULL AND v_a_company <> v_b_company THEN
    problem := 'the ends belong to different client companies';
    RETURN;
  END IF;
  company_id := COALESCE(v_a_company, v_b_company);
END;
$$;

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
