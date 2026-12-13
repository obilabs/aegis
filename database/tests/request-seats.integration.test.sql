-- Integration test: requests give seats.
--
--   T01  service_requests.license_id / seat_given_at / seat_given_by exist;
--        a license given on a request, and the account that gave it, cannot be
--        deleted from under it; a seat given has a license and a time
--   T02  one person, one seat per license (the item_links pair key)
--   T03  the link audit records the reason given (aegis.actor_reason), and
--        nothing when none is given
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

-- Fixtures: people and their accounts.
CREATE FUNCTION pg_temp.t_person(p_org uuid, p_first text, p_email text DEFAULT NULL, p_type text DEFAULT 'staff', p_company uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO people (organization_id, person_type, company_id, first_name, email)
  VALUES (p_org, p_type, p_company, p_first, p_email) RETURNING id $$;
CREATE FUNCTION pg_temp.t_account(p_person uuid, p_email text)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO accounts (organization_id, person_id, email, status)
  SELECT organization_id, id, p_email, 'active' FROM people WHERE id = p_person RETURNING id $$;

CREATE TEMP TABLE rs_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.rs_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM rs_fx WHERE k = p_k $$;

DO $$
DECLARE o uuid; c uuid; u uuid; s uuid; l1 uuid; l2 uuid; app uuid; ci uuid; sr uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('request seats test') RETURNING id INTO o;
  c := pg_temp.t_person(o, 'Ada');
  u := pg_temp.t_account(pg_temp.t_person(o, 'Ivy', 'it@seats.example'), 'it@seats.example');
  INSERT INTO services (organization_id, name) VALUES (o, 'Office') RETURNING id INTO s;
  INSERT INTO service_licenses (organization_id, service_id, name, seat_count) VALUES (o, s, 'Basic', 1) RETURNING id INTO l1;
  INSERT INTO service_licenses (organization_id, service_id, name, seat_count) VALUES (o, s, 'Standard', 2) RETURNING id INTO l2;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o, s, 'Word') RETURNING id INTO app;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id)
    VALUES (o, 'Word access', 'service_request', app) RETURNING id INTO ci;
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, c, ci, 'approved') RETURNING id INTO sr;
  INSERT INTO rs_fx VALUES ('org', o), ('c', c), ('u', u), ('s', s), ('l1', l1), ('l2', l2), ('sr', sr);
END $$;

-- ===========================================================================
-- T01: the seat given on a request
-- ===========================================================================
DO $$
DECLARE v_refused int := 0; v_n int;
BEGIN
  SELECT count(*) INTO v_n FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'service_requests'
     AND column_name IN ('license_id', 'seat_given_at', 'seat_given_by');
  ASSERT v_n = 3, format('T01: expected 3 new columns, found %s', v_n);

  ASSERT (SELECT confdeltype FROM pg_constraint WHERE conname = 'service_requests_license_id_fkey') = 'r',
    'T01: license_id is not ON DELETE RESTRICT';
  ASSERT (SELECT confdeltype FROM pg_constraint WHERE conname = 'service_requests_seat_given_by_fkey') = 'r',
    'T01: seat_given_by is not ON DELETE RESTRICT';

  UPDATE service_requests SET license_id = pg_temp.rs_v('l2'), seat_given_at = now(), seat_given_by = pg_temp.rs_v('u')
   WHERE id = pg_temp.rs_v('sr');

  BEGIN DELETE FROM service_licenses WHERE id = pg_temp.rs_v('l2');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  BEGIN DELETE FROM accounts WHERE id = pg_temp.rs_v('u');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE service_requests SET seat_given_at = NULL WHERE id = pg_temp.rs_v('sr');
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE service_requests SET license_id = gen_random_uuid() WHERE id = pg_temp.rs_v('sr');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 4, format('T01: expected 4 refusals, got %s', v_refused);
  ASSERT (SELECT license_id FROM service_requests WHERE id = pg_temp.rs_v('sr')) = pg_temp.rs_v('l2'),
    'T01: the license given was lost';
  RAISE NOTICE 'T01 passed (the seat given on a request)';
END $$;

-- ===========================================================================
-- T02: never two seats of the same license for one person
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.rs_v('org'); v_refused int := 0;
BEGIN
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.rs_v('c'), 'license', pg_temp.rs_v('l1'), 'license_holder');
  BEGIN
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (o, 'contact', pg_temp.rs_v('c'), 'license', pg_temp.rs_v('l1'), 'license_holder');
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 1, 'T02: a second seat of the same license was accepted';
  -- A seat on another license of the same service is fine.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.rs_v('c'), 'license', pg_temp.rs_v('l2'), 'license_holder');
  RAISE NOTICE 'T02 passed (one seat per license per person)';
END $$;

-- ===========================================================================
-- T03: the reason reaches the audit log
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.rs_v('org'); v_id uuid; v_audit record; v_ok boolean; v_why text;
        v_before bigint := (SELECT checked_rows FROM verify_audit_logs_chain());
BEGIN
  PERFORM set_config('aegis.actor_user_id', pg_temp.rs_v('u')::text, true);
  PERFORM set_config('aegis.actor_reason', 'released at offboarding', true);
  DELETE FROM item_links
   WHERE organization_id = o AND a_type = 'contact' AND a_id = pg_temp.rs_v('c')
     AND b_type = 'license' AND b_id = pg_temp.rs_v('l1') AND role = 'license_holder'
  RETURNING id INTO v_id;
  SELECT * INTO v_audit FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.remove';
  ASSERT v_audit.id IS NOT NULL, 'T03: the release wrote no audit row';
  ASSERT v_audit.actor_id = pg_temp.rs_v('u') AND v_audit.actor_type = 'account', 'T03: the release does not name the actor';
  ASSERT v_audit.changes_after->>'reason' = 'released at offboarding', 'T03: the reason was not recorded';
  ASSERT v_audit.changes_before->>'b_id' = pg_temp.rs_v('l1')::text, 'T03: the removed link was not recorded';

  -- A seat given carries its reason alongside the link.
  PERFORM set_config('aegis.actor_reason', 'given for request #1', true);
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.rs_v('c'), 'license', pg_temp.rs_v('l1'), 'license_holder') RETURNING id INTO v_id;
  SELECT * INTO v_audit FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.add';
  ASSERT v_audit.changes_after->>'reason' = 'given for request #1', 'T03: the reason of an add was not recorded';
  ASSERT v_audit.changes_after->>'role' = 'license_holder', 'T03: the add payload lost the link';

  -- No reason: nothing extra.
  PERFORM set_config('aegis.actor_reason', '', true);
  DELETE FROM item_links WHERE id = v_id;
  SELECT * INTO v_audit FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.remove';
  ASSERT v_audit.changes_after IS NULL, 'T03: a removal without a reason recorded one';

  SELECT ok, first_break_reason INTO v_ok, v_why FROM verify_audit_logs_chain();
  ASSERT v_ok, format('T03: link audit rows broke the chain: %s', v_why);
  ASSERT (SELECT checked_rows FROM verify_audit_logs_chain()) = v_before + 3, 'T03: the link rows are not on the chain';
  RAISE NOTICE 'T03 passed (the reason reaches the audit log)';
END $$;

ROLLBACK;
