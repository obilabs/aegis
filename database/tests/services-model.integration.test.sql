-- Integration test: the services model.
--
--   T01  services: name unique per organization (any case), kind and request
--        handling checked, vendor a company that cannot be deleted from under it
--   T02  service_licenses: cost >= 0, seats >= 0 or not counted, billing
--        period checked, a service with licenses or applications cannot be
--        deleted; an application must belong to a service
--   T03  people roles: one service owner per service, many license holders,
--        each role only on its own type; seats used = license_holder links
--   T04  a hard-deleted license or service takes its links with it
--   T05  software and system are no longer item types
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

CREATE TEMP TABLE sv_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.sv_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM sv_fx WHERE k = p_k $$;

DO $$
DECLARE o uuid; o2 uuid; vend uuid; c1 uuid; c2 uuid; c3 uuid; s uuid; s2 uuid; l uuid; l2 uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('services contract test') RETURNING id INTO o;
  INSERT INTO organizations (name) VALUES ('services contract other') RETURNING id INTO o2;
  INSERT INTO companies (organization_id, name, company_type) VALUES (o, 'Vendor Co', 'vendor') RETURNING id INTO vend;
  c1 := pg_temp.t_person(o, 'One');
  c2 := pg_temp.t_person(o, 'Two');
  c3 := pg_temp.t_person(o, 'Three');
  INSERT INTO services (organization_id, name, kind, vendor_id) VALUES (o, 'Mail', 'cloud', vend) RETURNING id INTO s;
  INSERT INTO services (organization_id, name) VALUES (o, 'Payroll') RETURNING id INTO s2;
  INSERT INTO service_licenses (organization_id, service_id, name, cost, currency_code, billing_period, seat_count)
    VALUES (o, s, 'Standard', 6, 'USD', 'month', 2) RETURNING id INTO l;
  INSERT INTO service_licenses (organization_id, service_id, name) VALUES (o, s, 'Kiosk') RETURNING id INTO l2;
  INSERT INTO sv_fx VALUES ('org', o), ('org2', o2), ('vend', vend), ('c1', c1), ('c2', c2), ('c3', c3),
    ('s', s), ('s2', s2), ('l', l), ('l2', l2);
END $$;

-- ===========================================================================
-- T01: services
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sv_v('org'); v_refused int := 0;
BEGIN
  ASSERT (SELECT request_handling FROM services WHERE id = pg_temp.sv_v('s')) = 'it_fulfils', 'T01: default request handling';
  BEGIN INSERT INTO services (organization_id, name) VALUES (o, 'MAIL');
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO services (organization_id, name, kind) VALUES (o, 'Bad kind', 'saas');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO services (organization_id, name, request_handling) VALUES (o, 'Bad handling', 'manager');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO services (organization_id, name) VALUES (o, '   ');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN DELETE FROM companies WHERE id = pg_temp.sv_v('vend');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 5, format('T01: expected 5 refusals, got %s', v_refused);
  -- The same name in another organization is fine.
  INSERT INTO services (organization_id, name) VALUES (pg_temp.sv_v('org2'), 'Mail');
  RAISE NOTICE 'T01 passed (services checked)';
END $$;

-- ===========================================================================
-- T02: licenses and applications
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sv_v('org'); s uuid := pg_temp.sv_v('s'); v_refused int := 0;
BEGIN
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, cost) VALUES (o, s, 'Negative', -1);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, seat_count) VALUES (o, s, 'Minus seats', -1);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name, billing_period) VALUES (o, s, 'Weekly', 'week');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO service_licenses (organization_id, service_id, name) VALUES (o, s, 'STANDARD');
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1; END;
  BEGIN  -- a license of another organization's service
    INSERT INTO service_licenses (organization_id, service_id, name) VALUES (pg_temp.sv_v('org2'), s, 'Cross');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO applications (organization_id, name) VALUES (o, 'No service');
  EXCEPTION WHEN not_null_violation THEN v_refused := v_refused + 1; END;
  BEGIN DELETE FROM services WHERE id = s;
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 7, format('T02: expected 7 refusals, got %s', v_refused);

  INSERT INTO applications (organization_id, service_id, name) VALUES (o, pg_temp.sv_v('s2'), 'Payroll web');
  BEGIN DELETE FROM services WHERE id = pg_temp.sv_v('s2');
    RAISE EXCEPTION 'T02: a service with an application was deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  ASSERT (SELECT cost FROM service_licenses WHERE id = pg_temp.sv_v('l2')) IS NULL, 'T02: a cost nobody entered is not null';
  RAISE NOTICE 'T02 passed (licenses and applications checked)';
END $$;

-- ===========================================================================
-- T03: service owner, license holders
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sv_v('org'); v_refused int := 0; v_used int;
BEGIN
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c1'), 'service', pg_temp.sv_v('s'), 'service_owner');
  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c2'), 'service', pg_temp.sv_v('s'), 'service_owner');
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1; END;
  -- Another person can still be an owner and an expert.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c2'), 'service', pg_temp.sv_v('s'), 'owner');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c3'), 'service', pg_temp.sv_v('s'), 'sme');

  -- Many holders of one license.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c1'), 'license', pg_temp.sv_v('l'), 'license_holder'),
           (o, 'contact', pg_temp.sv_v('c2'), 'license', pg_temp.sv_v('l'), 'license_holder');
  SELECT count(*) INTO v_used FROM item_links
   WHERE b_type = 'license' AND b_id = pg_temp.sv_v('l') AND role = 'license_holder';
  ASSERT v_used = 2, format('T03: expected 2 seats used, found %s', v_used);

  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c3'), 'service', pg_temp.sv_v('s'), 'license_holder');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.sv_v('c3'), 'license', pg_temp.sv_v('l'), 'service_owner');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  BEGIN  -- a license of another organization
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (pg_temp.sv_v('org2'), 'contact', pg_temp.sv_v('c3'), 'license', pg_temp.sv_v('l'), 'license_holder');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 4, format('T03: expected 4 refusals, got %s', v_refused);

  ASSERT item_link_people_role_types('application_owner') IS NULL, 'T03: application_owner is still a people role';
  RAISE NOTICE 'T03 passed (one service owner, many license holders)';
END $$;

-- ===========================================================================
-- T04: hard deletes take their links
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sv_v('org'); v_n int;
BEGIN
  DELETE FROM service_licenses WHERE id = pg_temp.sv_v('l');
  SELECT count(*) INTO v_n FROM item_links WHERE b_type = 'license' AND b_id = pg_temp.sv_v('l');
  ASSERT v_n = 0, 'T04: a deleted license kept its seats';

  DELETE FROM service_licenses WHERE service_id = pg_temp.sv_v('s');
  DELETE FROM services WHERE id = pg_temp.sv_v('s');
  SELECT count(*) INTO v_n FROM item_links WHERE b_type = 'service' AND b_id = pg_temp.sv_v('s');
  ASSERT v_n = 0, 'T04: a deleted service kept its links';
  RAISE NOTICE 'T04 passed (deleted services and licenses take their links)';
END $$;

-- ===========================================================================
-- T05: software and system are gone as item types
-- ===========================================================================
DO $$
DECLARE v_def text;
BEGIN
  -- Read from the CHECKs: the validate trigger would refuse a made-up item
  -- before the CHECK is reached.
  FOR v_def IN SELECT pg_get_constraintdef(oid) FROM pg_constraint
                WHERE conname IN ('item_links_a_type_check', 'item_links_b_type_check') LOOP
    ASSERT v_def LIKE '%''service''%' AND v_def LIKE '%''license''%', format('T05: service or license missing: %s', v_def);
    ASSERT v_def NOT LIKE '%''software''%' AND v_def NOT LIKE '%''system''%', format('T05: software or system still allowed: %s', v_def);
  END LOOP;
  ASSERT (SELECT count(*) FROM pg_constraint WHERE conname IN ('item_links_a_type_check', 'item_links_b_type_check')) = 2,
    'T05: a type CHECK is missing';
  ASSERT to_regclass('public.software') IS NULL, 'T05: the software table is still there';
  RAISE NOTICE 'T05 passed (software and system are not item types)';
END $$;

ROLLBACK;
