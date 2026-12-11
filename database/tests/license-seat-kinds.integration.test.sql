-- Integration test: migration 113, license seat kinds and device licenses.
--
--   T01  backfill: a license with a seat count is fixed, one without is
--        not_entered (re-run on rows set back to how 112 left them)
--   T02  seat_limit CHECKs: the three values only, and seat_count set exactly
--        when fixed; a row written without seat_limit takes it from seat_count
--   T03  assigned_to: people by default, people or devices only
--   T04  holders of the right kind: a people license refuses a device_license
--        asset, a device license refuses a license_holder contact, and
--        device_license joins an asset and a license and nothing else
--   T05  assigned_to cannot change while the license has holders
--   T06  migration 113 runs again and changes nothing
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE TEMP TABLE sk_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.sk_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM sk_fx WHERE k = p_k $$;

DO $$
DECLARE o uuid; c uuid; a1 uuid; a2 uuid; s uuid; lp uuid; ld uuid; ln uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('seat kinds test') RETURNING id INTO o;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (o, 'Ada', 'Kind') RETURNING id INTO c;
  INSERT INTO assets (organization_id, name) VALUES (o, 'CAD-01') RETURNING id INTO a1;
  INSERT INTO assets (organization_id, name) VALUES (o, 'CAD-02') RETURNING id INTO a2;
  INSERT INTO services (organization_id, name) VALUES (o, 'Autodesk') RETURNING id INTO s;
  -- Written the way code from before 113 writes: no seat_limit, no assigned_to.
  INSERT INTO service_licenses (organization_id, service_id, name, seat_count) VALUES (o, s, 'Per user', 3) RETURNING id INTO lp;
  INSERT INTO service_licenses (organization_id, service_id, name, seat_count) VALUES (o, s, 'Site', NULL) RETURNING id INTO ln;
  INSERT INTO service_licenses (organization_id, service_id, name, seat_limit, seat_count, assigned_to)
    VALUES (o, s, 'AutoCAD', 'fixed', 2, 'devices') RETURNING id INTO ld;
  INSERT INTO sk_fx VALUES ('org', o), ('c', c), ('a1', a1), ('a2', a2), ('s', s), ('lp', lp), ('ld', ld), ('ln', ln);
END $$;

-- ===========================================================================
-- T01: backfill
-- ===========================================================================
DO $$
BEGIN
  ASSERT (SELECT seat_limit FROM service_licenses WHERE id = pg_temp.sk_v('lp')) = 'fixed',
    'T01: a license with a seat count is not fixed';
  ASSERT (SELECT seat_limit FROM service_licenses WHERE id = pg_temp.sk_v('ln')) = 'not_entered',
    'T01: a license without a seat count is not not_entered';
  ASSERT (SELECT attnotnull FROM pg_attribute WHERE attrelid = 'public.service_licenses'::regclass AND attname = 'seat_limit'),
    'T01: seat_limit is not NOT NULL';
  RAISE NOTICE 'T01 passed (backfill and default from seat_count)';
END $$;

-- The backfill itself, on rows put back the way 112 left them (no column):
-- drop the column and its checks, then run 113 again.
ALTER TABLE service_licenses DROP CONSTRAINT service_licenses_seat_limit_count_check;
ALTER TABLE service_licenses DROP CONSTRAINT service_licenses_seat_limit_check;
ALTER TABLE service_licenses DISABLE TRIGGER trg_service_licenses_seat_rules;
ALTER TABLE service_licenses DROP COLUMN seat_limit;

\set item_links_outer_txn 1
\ir ../migrations/113_license_seat_kinds.sql
\unset item_links_outer_txn

DO $$
BEGIN
  ASSERT (SELECT seat_limit FROM service_licenses WHERE id = pg_temp.sk_v('lp')) = 'fixed', 'T01: backfill did not make a counted license fixed';
  ASSERT (SELECT seat_limit FROM service_licenses WHERE id = pg_temp.sk_v('ln')) = 'not_entered', 'T01: backfill did not make an empty count not_entered';
  ASSERT (SELECT seat_limit FROM service_licenses WHERE id = pg_temp.sk_v('ld')) = 'fixed', 'T01: backfill lost a fixed device license';
  ASSERT NOT EXISTS (SELECT 1 FROM service_licenses WHERE seat_limit = 'unlimited'), 'T01: backfill invented an unlimited license';
  ASSERT (SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_service_licenses_seat_rules') = 'O',
    'T01: the seat rules trigger is not enabled after 113';
  RAISE NOTICE 'T01 passed (backfill from seat_count; never unlimited)';
END $$;

-- ===========================================================================
-- T02: seat_limit checks
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sk_v('org'); s uuid := pg_temp.sk_v('s'); v_refused int := 0; v_id uuid;
BEGIN
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, seat_limit, seat_count) VALUES (o, s, 'x1', 'some', NULL);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, seat_limit, seat_count) VALUES (o, s, 'x2', 'unlimited', 5);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, seat_limit, seat_count) VALUES (o, s, 'x3', 'not_entered', 5);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, seat_limit, seat_count) VALUES (o, s, 'x4', 'fixed', NULL);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE service_licenses SET seat_count = NULL WHERE id = pg_temp.sk_v('lp');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 5, format('T02: expected 5 refusals, got %s', v_refused);

  INSERT INTO service_licenses (organization_id, service_id, name, seat_limit, seat_count)
    VALUES (o, s, 'Enterprise', 'unlimited', NULL) RETURNING id INTO v_id;
  ASSERT (SELECT seat_limit FROM service_licenses WHERE id = v_id) = 'unlimited', 'T02: unlimited was not kept';
  UPDATE service_licenses SET seat_limit = 'fixed', seat_count = 10 WHERE id = v_id;
  UPDATE service_licenses SET seat_limit = 'not_entered', seat_count = NULL WHERE id = v_id;
  RAISE NOTICE 'T02 passed (seat_limit and seat_count agree)';
END $$;

-- ===========================================================================
-- T03: assigned_to
-- ===========================================================================
DO $$
DECLARE v_refused int := 0;
BEGIN
  ASSERT (SELECT assigned_to FROM service_licenses WHERE id = pg_temp.sk_v('lp')) = 'people', 'T03: the default is not people';
  BEGIN UPDATE service_licenses SET assigned_to = 'robots' WHERE id = pg_temp.sk_v('ln');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 1, 'T03: assigned_to took a value outside people / devices';
  RAISE NOTICE 'T03 passed (assigned_to)';
END $$;

-- ===========================================================================
-- T04: holders of the right kind
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sk_v('org'); v_refused int := 0; v_msg text;
BEGIN
  -- Right kinds are accepted.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sk_v('c'), 'license', pg_temp.sk_v('lp'), 'license_holder');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'asset', pg_temp.sk_v('a1'), 'license', pg_temp.sk_v('ld'), 'device_license');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'asset', pg_temp.sk_v('a2'), 'license', pg_temp.sk_v('ld'), 'device_license');

  -- A device seat on a people license.
  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'asset', pg_temp.sk_v('a1'), 'license', pg_temp.sk_v('lp'), 'device_license');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT; END;
  ASSERT v_msg LIKE '%held by people, not devices%', format('T04: unexpected message %s', v_msg);
  -- A person on a device license.
  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sk_v('c'), 'license', pg_temp.sk_v('ld'), 'license_holder');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; GET STACKED DIAGNOSTICS v_msg = MESSAGE_TEXT; END;
  ASSERT v_msg LIKE '%held by devices, not people%', format('T04: unexpected message %s', v_msg);
  -- device_license on any other pair.
  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'asset', pg_temp.sk_v('a1'), 'service', pg_temp.sk_v('s'), 'device_license');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sk_v('c'), 'license', pg_temp.sk_v('ld'), 'device_license');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 4, format('T04: expected 4 refusals, got %s', v_refused);

  ASSERT (SELECT count(*) FROM item_links WHERE b_id = pg_temp.sk_v('ld') AND role = 'device_license') = 2,
    'T04: the device license does not have its two devices';
  RAISE NOTICE 'T04 passed (holders of the right kind)';
END $$;

-- ===========================================================================
-- T05: who holds it cannot change while it has holders
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sk_v('org'); v_refused int := 0;
BEGIN
  BEGIN UPDATE service_licenses SET assigned_to = 'people' WHERE id = pg_temp.sk_v('ld');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE service_licenses SET assigned_to = 'devices' WHERE id = pg_temp.sk_v('lp');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 2, format('T05: expected 2 refusals, got %s', v_refused);
  -- Other changes to a license with holders are fine.
  UPDATE service_licenses SET notes = 'renewed' WHERE id = pg_temp.sk_v('ld');
  -- With no holders it can change.
  UPDATE service_licenses SET assigned_to = 'devices' WHERE id = pg_temp.sk_v('ln');
  DELETE FROM item_links WHERE b_id = pg_temp.sk_v('ld');
  UPDATE service_licenses SET assigned_to = 'people' WHERE id = pg_temp.sk_v('ld');
  RAISE NOTICE 'T05 passed (held-by locked while there are holders)';
END $$;

-- ===========================================================================
-- T06: 113 runs again and changes nothing
-- ===========================================================================
CREATE TEMP TABLE sk_before AS
  SELECT (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.service_licenses'::regclass) AS constraints,
         (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.service_licenses'::regclass) AS triggers,
         (SELECT count(*) FROM information_schema.columns WHERE table_name = 'service_licenses') AS columns,
         (SELECT string_agg(id::text || seat_limit || assigned_to || COALESCE(seat_count::text, '-'), ',' ORDER BY id)
            FROM service_licenses WHERE organization_id = pg_temp.sk_v('org')) AS rows;

\set item_links_outer_txn 1
\ir ../migrations/113_license_seat_kinds.sql
\unset item_links_outer_txn

DO $$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM sk_before;
  ASSERT (SELECT count(*) FROM pg_constraint WHERE conrelid = 'public.service_licenses'::regclass) = b.constraints,
    'T06: running 113 again added constraints';
  ASSERT (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.service_licenses'::regclass) = b.triggers,
    'T06: running 113 again added triggers';
  ASSERT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'service_licenses') = b.columns,
    'T06: running 113 again added columns';
  ASSERT (SELECT string_agg(id::text || seat_limit || assigned_to || COALESCE(seat_count::text, '-'), ',' ORDER BY id)
            FROM service_licenses WHERE organization_id = pg_temp.sk_v('org')) = b.rows,
    'T06: running 113 again changed a license';
  RAISE NOTICE 'T06 passed (113 runs again and changes nothing)';
END $$;

ROLLBACK;
