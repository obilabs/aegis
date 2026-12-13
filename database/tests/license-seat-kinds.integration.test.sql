-- Integration test: license seat kinds and device licenses.
--
--   T01  a license written without seat_limit takes it from seat_count: a
--        count makes it fixed, no count makes it not_entered
--   T02  seat_limit CHECKs: the three values only, and seat_count set exactly
--        when fixed; a row written without seat_limit takes it from seat_count
--   T03  assigned_to: people by default, people or devices only
--   T04  holders of the right kind: a people license refuses a device_license
--        asset, a device license refuses a license_holder contact, and
--        device_license joins an asset and a license and nothing else
--   T05  assigned_to cannot change while the license has holders
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

-- Fixtures: people.
CREATE FUNCTION pg_temp.t_person(p_org uuid, p_first text, p_email text DEFAULT NULL, p_type text DEFAULT 'staff', p_company uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO people (organization_id, person_type, company_id, first_name, email)
  VALUES (p_org, p_type, p_company, p_first, p_email) RETURNING id $$;

CREATE TEMP TABLE sk_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.sk_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM sk_fx WHERE k = p_k $$;

DO $$
DECLARE o uuid; c uuid; a1 uuid; a2 uuid; s uuid; lp uuid; ld uuid; ln uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('seat kinds test') RETURNING id INTO o;
  c := pg_temp.t_person(o, 'Ada');
  INSERT INTO assets (organization_id, name) VALUES (o, 'CAD-01') RETURNING id INTO a1;
  INSERT INTO assets (organization_id, name) VALUES (o, 'CAD-02') RETURNING id INTO a2;
  INSERT INTO services (organization_id, name) VALUES (o, 'Autodesk') RETURNING id INTO s;
  -- Written without seat_limit or assigned_to: both come from the defaults.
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
  RAISE NOTICE 'T01 passed (seat_limit from seat_count)';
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

ROLLBACK;
