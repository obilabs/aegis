-- Integration test: the approval chain.
--
--   T01  services.approval_chain takes the five chains or NULL (the
--        organization default); request_handling is only who fulfils
--   T02  request_approvals: an IT step has no approver, any other step has
--        one; decided_as and decision take the known values; decided_by is
--        RESTRICT; one waiting step per request
--   T03  aegis_check_reports_to (called before people.reports_to_id is
--        written): refuses self, a loop, a manager in another organization, a
--        deleted manager; request_approvals(decided_by) is indexed
--
-- Self-sufficient: creates its own organizations. Wrapped in BEGIN/ROLLBACK.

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

CREATE TEMP TABLE ac_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.ac_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ac_fx WHERE k = p_k $$;

-- People of the main organization: requester Ada (reports to manager Mia),
-- catalog item owner Cat, IT Ivy; one person in a second organization.
DO $$
DECLARE
  o uuid; o2 uuid;
  ca uuid; cm uuid; ci_c uuid; cx uuid; c2 uuid;
  um uuid; ui uuid; ux uuid;
  s_def uuid; a_def uuid; k_def uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('approval chain test') RETURNING id INTO o;
  cm   := pg_temp.t_person(o, 'Mia');
  ca   := pg_temp.t_person(o, 'Ada');
  UPDATE people SET reports_to_id = cm WHERE id = ca;
  ci_c := pg_temp.t_person(o, 'Cat');
  cx   := pg_temp.t_person(o, 'Ivy');
  PERFORM pg_temp.t_account(ca, 'ada@ac.example');
  um := pg_temp.t_account(cm, 'mia@ac.example');
  ui := pg_temp.t_account(ci_c, 'cat@ac.example');
  ux := pg_temp.t_account(cx, 'ivy@ac.example');

  INSERT INTO services (organization_id, name) VALUES (o, 'Default svc') RETURNING id INTO s_def;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o, s_def, 'App def') RETURNING id INTO a_def;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o, 'Def access', 'service_request', a_def) RETURNING id INTO k_def;

  INSERT INTO organizations (name) VALUES ('approval chain other') RETURNING id INTO o2;
  c2 := pg_temp.t_person(o2, 'Requester2');

  INSERT INTO ac_fx VALUES
    ('org', o), ('ca', ca), ('cm', cm), ('cx', cx), ('ci_c', ci_c),
    ('um', um), ('ui', ui), ('ux', ux), ('s_def', s_def), ('k_def', k_def), ('o2c', c2);
END $$;

-- ===========================================================================
-- T01: services
-- ===========================================================================
DO $$
DECLARE v_refused int := 0; s uuid := pg_temp.ac_v('s_def');
BEGIN
  ASSERT (SELECT approval_chain FROM services WHERE id = s) IS NULL, 'T01: a new service has its own chain';
  ASSERT (SELECT request_handling FROM services WHERE id = s) = 'it_fulfils', 'T01: request handling default is not it_fulfils';
  UPDATE services SET approval_chain = 'none' WHERE id = s;
  UPDATE services SET approval_chain = 'manager' WHERE id = s;
  UPDATE services SET approval_chain = 'service_owner' WHERE id = s;
  UPDATE services SET approval_chain = 'manager_then_owner' WHERE id = s;
  UPDATE services SET approval_chain = 'it' WHERE id = s;
  UPDATE services SET approval_chain = NULL, request_handling = 'owner_fulfils' WHERE id = s;
  BEGIN UPDATE services SET approval_chain = 'owner' WHERE id = s;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE services SET request_handling = 'it_only' WHERE id = s;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE services SET request_handling = 'owner_handles' WHERE id = s;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 3, format('T01: expected 3 refusals, got %s', v_refused);
  UPDATE services SET request_handling = 'it_fulfils' WHERE id = s;
  RAISE NOTICE 'T01 passed (approval_chain and request_handling)';
END $$;

-- ===========================================================================
-- T02: request_approvals
-- ===========================================================================
DO $$
DECLARE v_refused int := 0; v_sr uuid; o uuid := pg_temp.ac_v('org');
BEGIN
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'cancelled') RETURNING id INTO v_sr;
  -- An IT step has no approver; any other step has one.
  INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id, route_reason)
    VALUES (v_sr, 1, 'it', NULL, 'no_manager');
  BEGIN INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id) VALUES (v_sr, 2, 'owner', NULL);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  -- One waiting step per request.
  BEGIN INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id) VALUES (v_sr, 2, 'manager', pg_temp.ac_v('um'));
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id) VALUES (v_sr, 2, 'boss', pg_temp.ac_v('um'));
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE request_approvals SET decision = 'maybe' WHERE request_id = v_sr;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE request_approvals SET decision = 'approved', decided_as = 'boss' WHERE request_id = v_sr;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 5, format('T02: expected 5 refusals, got %s', v_refused);

  UPDATE request_approvals SET decision = 'approved', decided_at = now(), decided_as = 'it', decided_by = pg_temp.ac_v('ux')
   WHERE request_id = v_sr;
  INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id, route_reason)
    VALUES (v_sr, 2, 'manager', pg_temp.ac_v('um'), 'manager');
  UPDATE request_approvals SET decision = 'approved', decided_at = now(), decided_as = 'stand_in',
         decided_by = pg_temp.ac_v('ui'), delegated_from = pg_temp.ac_v('um')
   WHERE request_id = v_sr AND step_order = 2;
  UPDATE request_approvals SET decided_as = 'it_override' WHERE request_id = v_sr AND step_order = 2;
  UPDATE request_approvals SET decision = 'cancelled' WHERE request_id = v_sr AND step_order = 2;

  ASSERT (SELECT confdeltype FROM pg_constraint WHERE conname = 'request_approvals_decided_by_fkey') = 'r',
    'T02: decided_by is not ON DELETE RESTRICT';
  BEGIN DELETE FROM accounts WHERE id = pg_temp.ac_v('ux');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 6, 'T02: an account that decided a step was deleted';
  ASSERT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'service_requests' AND column_name = 'cancel_reason'),
    'T02: service_requests.cancel_reason is missing';
  DELETE FROM service_requests WHERE id = v_sr;
  RAISE NOTICE 'T02 passed (steps, approvers, values, one waiting step)';
END $$;

-- ===========================================================================
-- T03: reporting lines (aegis_check_reports_to)
-- ===========================================================================
DO $$
DECLARE
  v_refused int := 0; v_msg text; o uuid := pg_temp.ac_v('org');
  ca uuid := pg_temp.ac_v('ca'); cm uuid := pg_temp.ac_v('cm'); cx uuid := pg_temp.ac_v('cx'); cdel uuid;
BEGIN
  -- Ada reports to Mia.
  BEGIN PERFORM aegis_check_reports_to(ca, o, ca);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; v_msg := SQLERRM; END;
  ASSERT v_msg = 'A person cannot be their own manager', format('T03: self refused with %s', v_msg);
  BEGIN PERFORM aegis_check_reports_to(cm, o, ca);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; v_msg := SQLERRM; END;
  ASSERT v_msg LIKE 'That person reports to this one%', format('T03: loop refused with %s', v_msg);
  -- A longer loop: Ivy reports to Ada; Mia to Ivy would close Mia > Ada > Ivy > Mia.
  PERFORM aegis_check_reports_to(cx, o, ca);
  UPDATE people SET reports_to_id = ca WHERE id = cx;
  BEGIN PERFORM aegis_check_reports_to(cm, o, cx);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN PERFORM aegis_check_reports_to(ca, o, pg_temp.ac_v('o2c'));
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; v_msg := SQLERRM; END;
  ASSERT v_msg = 'Manager not found in this organization', format('T03: another organization refused with %s', v_msg);
  INSERT INTO people (organization_id, person_type, first_name, deleted_at)
    VALUES (o, 'staff', 'Former', now()) RETURNING id INTO cdel;
  BEGIN PERFORM aegis_check_reports_to(cx, o, cdel);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  -- A new person (no id yet) with a deleted manager.
  BEGIN PERFORM aegis_check_reports_to(NULL, o, cdel);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 6, format('T03: expected 6 refusals, got %s', v_refused);

  ASSERT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'request_approvals_decided_by_idx'),
    'T03: request_approvals(decided_by) has no index';
  RAISE NOTICE 'T03 passed (reporting lines: no self, no loop, same organization, no deleted manager)';
END $$;

ROLLBACK;
