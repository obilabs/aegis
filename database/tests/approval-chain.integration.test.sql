-- Integration test: migration 115, the approval chain.
--
--   T01  services.approval_chain takes the five chains or NULL (the
--        organization default); request_handling is only who fulfils
--   T02  request_approvals: an IT step has no approver, any other step has
--        one; decided_as and decision take the known values; decided_by is
--        RESTRICT; one waiting step per request
--   T03  115 on data shaped like 114: services keep what they meant
--        (owner_approves -> default, it_only -> it, owner_handles -> owner
--        approves and fulfils); each request waiting for approval gets its
--        current step, resolved once (the owner, the catalog item owner, IT
--        with the reason: no owner, the requester is the owner, the owner
--        role turned off, an IT service; the manager or IT when the default
--        says manager); requests that are not waiting, or already have a
--        waiting step, are left alone; rows from 110 get decided_by and
--        approver_kind; both moves are audited
--   T04  115 runs again and changes nothing
--
-- Self-sufficient: creates its own organizations. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE TEMP TABLE ac_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.ac_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ac_fx WHERE k = p_k $$;

-- People of the main organization: requester A, manager M, owner O, IT I.
DO $$
DECLARE
  o uuid; o2 uuid; o3 uuid;
  ca uuid; cm uuid; co uuid; ci_c uuid; cx uuid;
  ua uuid; um uuid; uo uuid; ui uuid; ux uuid;
  s_def uuid; s_it uuid; s_hand uuid; s_none uuid;
  a_def uuid; a_it uuid; a_hand uuid; a_none uuid;
  k_def uuid; k_it uuid; k_hand uuid; k_none uuid; k_own uuid;
  c2 uuid; u2 uuid; co2 uuid; uo2 uuid; s2 uuid; a2 uuid; k2 uuid;
  c3a uuid; c3m uuid; u3a uuid; u3m uuid; c3n uuid; u3n uuid; s3 uuid; a3 uuid; k3 uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('approval chain test') RETURNING id INTO o;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (o, 'Mia', 'Manager') RETURNING id INTO cm;
  INSERT INTO contacts (organization_id, first_name, last_name, reports_to_id) VALUES (o, 'Ada', 'Asker', cm) RETURNING id INTO ca;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (o, 'Olive', 'Owner') RETURNING id INTO co;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (o, 'Cat', 'Itemowner') RETURNING id INTO ci_c;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (o, 'Ivy', 'It') RETURNING id INTO cx;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'ada@ac.example', ca) RETURNING id INTO ua;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'mia@ac.example', cm) RETURNING id INTO um;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'olive@ac.example', co) RETURNING id INTO uo;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'cat@ac.example', ci_c) RETURNING id INTO ui;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'ivy@ac.example', cx) RETURNING id INTO ux;

  INSERT INTO services (organization_id, name) VALUES (o, 'Default svc') RETURNING id INTO s_def;
  INSERT INTO services (organization_id, name) VALUES (o, 'IT svc') RETURNING id INTO s_it;
  INSERT INTO services (organization_id, name) VALUES (o, 'Owner handles svc') RETURNING id INTO s_hand;
  INSERT INTO services (organization_id, name) VALUES (o, 'Ownerless svc') RETURNING id INTO s_none;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o, s_def, 'App def') RETURNING id INTO a_def;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o, s_it, 'App it') RETURNING id INTO a_it;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o, s_hand, 'App hand') RETURNING id INTO a_hand;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o, s_none, 'App none') RETURNING id INTO a_none;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o, 'Def access', 'service_request', a_def) RETURNING id INTO k_def;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o, 'It access', 'service_request', a_it) RETURNING id INTO k_it;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o, 'Hand access', 'service_request', a_hand) RETURNING id INTO k_hand;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o, 'None access', 'service_request', a_none) RETURNING id INTO k_none;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o, 'Own item', 'service_request', a_def) RETURNING id INTO k_own;

  -- Olive owns three services; Cat owns one catalog item of the default service.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES
    (o, 'contact', co, 'service', s_def, 'service_owner'),
    (o, 'contact', co, 'service', s_it, 'service_owner'),
    (o, 'contact', co, 'service', s_hand, 'service_owner'),
    (o, 'catalog_item', k_own, 'contact', ci_c, 'catalog_item_owner');

  -- A second organization with the service owner role turned off.
  INSERT INTO organizations (name, settings) VALUES ('approval chain roles off', '{"people_roles_tracked": ["sme"]}') RETURNING id INTO o2;
  INSERT INTO contacts (organization_id, first_name) VALUES (o2, 'Requester2') RETURNING id INTO c2;
  INSERT INTO contacts (organization_id, first_name) VALUES (o2, 'Owner2') RETURNING id INTO co2;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o2, 'r2@ac.example', c2) RETURNING id INTO u2;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o2, 'o2@ac.example', co2) RETURNING id INTO uo2;
  INSERT INTO services (organization_id, name) VALUES (o2, 'Svc2') RETURNING id INTO s2;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o2, s2, 'App2') RETURNING id INTO a2;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o2, 'Item2', 'service_request', a2) RETURNING id INTO k2;
  -- Owner2 owns the service, but the role is not tracked, so it is ignored.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o2, 'contact', co2, 'service', s2, 'service_owner');

  -- A third organization whose default says manager, then owner; the manager is the owner.
  INSERT INTO organizations (name, settings) VALUES ('approval chain manager default', '{"request_approval_chain": "manager_then_owner"}') RETURNING id INTO o3;
  INSERT INTO contacts (organization_id, first_name) VALUES (o3, 'Boss3') RETURNING id INTO c3m;
  INSERT INTO contacts (organization_id, first_name, reports_to_id) VALUES (o3, 'Worker3', c3m) RETURNING id INTO c3a;
  INSERT INTO contacts (organization_id, first_name) VALUES (o3, 'Loner3') RETURNING id INTO c3n;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o3, 'b3@ac.example', c3m) RETURNING id INTO u3m;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o3, 'w3@ac.example', c3a) RETURNING id INTO u3a;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o3, 'l3@ac.example', c3n) RETURNING id INTO u3n;
  INSERT INTO services (organization_id, name) VALUES (o3, 'Svc3') RETURNING id INTO s3;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o3, s3, 'App3') RETURNING id INTO a3;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o3, 'Item3', 'service_request', a3) RETURNING id INTO k3;
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o3, 'contact', c3m, 'service', s3, 'service_owner');

  INSERT INTO ac_fx VALUES
    ('org', o), ('org2', o2), ('org3', o3),
    ('ca', ca), ('cm', cm), ('co', co), ('ua', ua), ('um', um), ('uo', uo), ('ui', ui), ('ux', ux),
    ('s_def', s_def), ('s_it', s_it), ('s_hand', s_hand), ('s_none', s_none),
    ('k_def', k_def), ('k_it', k_it), ('k_hand', k_hand), ('k_none', k_none), ('k_own', k_own),
    ('c2', c2), ('k2', k2), ('c3a', c3a), ('c3n', c3n), ('u3m', u3m), ('k3', k3);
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
  BEGIN DELETE FROM users WHERE id = pg_temp.ac_v('ux');
  EXCEPTION WHEN foreign_key_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 6, 'T02: a user who decided a step was deleted';
  ASSERT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'service_requests' AND column_name = 'cancel_reason'),
    'T02: service_requests.cancel_reason is missing';
  DELETE FROM service_requests WHERE id = v_sr;
  RAISE NOTICE 'T02 passed (steps, approvers, values, one waiting step)';
END $$;

-- ===========================================================================
-- T03: 115 on data shaped like 114
-- ===========================================================================

-- Services as 114 left them: the old request handling, no approval chain.
ALTER TABLE services DROP CONSTRAINT services_request_handling_check;
UPDATE services SET approval_chain = NULL;
UPDATE services SET request_handling = 'owner_approves' WHERE id IN (pg_temp.ac_v('s_def'), pg_temp.ac_v('s_none'));
UPDATE services SET request_handling = 'it_only' WHERE id = pg_temp.ac_v('s_it');
UPDATE services SET request_handling = 'owner_handles' WHERE id = pg_temp.ac_v('s_hand');
UPDATE services SET request_handling = 'owner_approves' WHERE organization_id IN (pg_temp.ac_v('org2'), pg_temp.ac_v('org3'));

DO $$
DECLARE o uuid := pg_temp.ac_v('org'); v_sr uuid;
BEGIN
  -- Requests waiting for approval, without a step (as before 115).
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_owner', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_it'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_it', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_none'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_noowner', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('co'), pg_temp.ac_v('k_hand'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_self', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_own'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_item', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (pg_temp.ac_v('org2'), pg_temp.ac_v('c2'), pg_temp.ac_v('k2'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_roleoff', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (pg_temp.ac_v('org3'), pg_temp.ac_v('c3a'), pg_temp.ac_v('k3'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_mgr', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (pg_temp.ac_v('org3'), pg_temp.ac_v('c3n'), pg_temp.ac_v('k3'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_nomgr', v_sr);

  -- Left alone: an approved request with its 110 decision, and a waiting
  -- request that already has its step.
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'approved') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_done', v_sr);
  INSERT INTO request_approvals (request_id, approver_id, decision, decision_notes, decided_at, decided_as)
    VALUES (v_sr, pg_temp.ac_v('uo'), 'approved', NULL, now(), 'owner');
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_has', v_sr);
  INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id, route_reason)
    VALUES (v_sr, 1, 'manager', pg_temp.ac_v('um'), 'manager');
  -- A 110 override row, decided by an administrator.
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'rejected') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_override', v_sr);
  INSERT INTO request_approvals (request_id, approver_id, decision, decision_notes, decided_at, decided_as)
    VALUES (v_sr, pg_temp.ac_v('ux'), 'rejected', 'on leave', now(), 'admin_override');
END $$;

-- The legacy rows as 110 wrote them.
UPDATE request_approvals SET decided_by = NULL, approver_kind = NULL
 WHERE request_id IN (pg_temp.ac_v('r_done'), pg_temp.ac_v('r_override'));

CREATE TEMP TABLE ac_audit_before AS SELECT count(*) AS n FROM audit_log WHERE action IN ('services_approval_chain_split', 'service_request_steps_recorded');

\set item_links_outer_txn 1
\ir ../migrations/115_approval_chain.sql
\unset item_links_outer_txn

CREATE FUNCTION pg_temp.ac_step(p_k text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(format('%s/%s/%s/%s', ra.step_order, ra.approver_kind, COALESCE(ra.approver_id::text, '-'), ra.route_reason), ',')
    FROM request_approvals ra WHERE ra.request_id = pg_temp.ac_v(p_k) AND ra.decision IS NULL
$$;

DO $$
BEGIN
  -- Services keep what they meant.
  ASSERT (SELECT (request_handling, approval_chain) FROM services WHERE id = pg_temp.ac_v('s_def'))
       = ROW('it_fulfils'::varchar, NULL::varchar), 'T03: owner_approves did not become it_fulfils with the default chain';
  ASSERT (SELECT (request_handling, approval_chain) FROM services WHERE id = pg_temp.ac_v('s_it'))
       = ROW('it_fulfils'::varchar, 'it'::varchar), 'T03: it_only did not become an IT chain';
  ASSERT (SELECT (request_handling, approval_chain) FROM services WHERE id = pg_temp.ac_v('s_hand'))
       = ROW('owner_fulfils'::varchar, 'service_owner'::varchar), 'T03: owner_handles did not become owner approves and fulfils';
  ASSERT NOT EXISTS (SELECT 1 FROM services WHERE request_handling NOT IN ('it_fulfils', 'owner_fulfils')),
    'T03: a service kept an old request handling';

  -- Each waiting request has its current step, resolved once.
  ASSERT pg_temp.ac_step('r_owner') = format('1/owner/%s/service_owner', pg_temp.ac_v('uo')), format('T03: r_owner %s', pg_temp.ac_step('r_owner'));
  ASSERT pg_temp.ac_step('r_it') = '1/it/-/it_setting', format('T03: r_it %s', pg_temp.ac_step('r_it'));
  ASSERT pg_temp.ac_step('r_noowner') = '1/it/-/no_owner', format('T03: r_noowner %s', pg_temp.ac_step('r_noowner'));
  ASSERT pg_temp.ac_step('r_self') = '1/it/-/self', format('T03: r_self %s', pg_temp.ac_step('r_self'));
  ASSERT pg_temp.ac_step('r_item') = format('1/owner/%s/catalog_item_owner', pg_temp.ac_v('ui')), format('T03: r_item %s', pg_temp.ac_step('r_item'));
  ASSERT pg_temp.ac_step('r_roleoff') = '1/it/-/owner_role_off', format('T03: r_roleoff %s', pg_temp.ac_step('r_roleoff'));
  ASSERT pg_temp.ac_step('r_mgr') = format('1/manager/%s/manager_is_owner', pg_temp.ac_v('u3m')), format('T03: r_mgr %s', pg_temp.ac_step('r_mgr'));
  ASSERT pg_temp.ac_step('r_nomgr') = '1/it/-/no_manager', format('T03: r_nomgr %s', pg_temp.ac_step('r_nomgr'));

  -- Left alone.
  ASSERT pg_temp.ac_step('r_has') = format('1/manager/%s/manager', pg_temp.ac_v('um')), 'T03: a waiting step was replaced';
  ASSERT (SELECT count(*) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_has')) = 1, 'T03: a second step was added';
  ASSERT (SELECT count(*) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_done')) = 1, 'T03: an approved request got a step';
  ASSERT NOT EXISTS (SELECT 1 FROM service_requests sr WHERE sr.status = 'pending_approval'
                      AND NOT EXISTS (SELECT 1 FROM request_approvals ra WHERE ra.request_id = sr.id AND ra.decision IS NULL)),
    'T03: a waiting request has no step';
  ASSERT (SELECT count(*) FROM service_requests WHERE status = 'pending_approval'
           AND organization_id IN (pg_temp.ac_v('org'), pg_temp.ac_v('org2'), pg_temp.ac_v('org3'))) = 9,
    'T03: the migration changed a request''s status';

  -- 110 rows: who decided, and as what.
  ASSERT (SELECT (decided_by, approver_kind) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_done'))
       = ROW(pg_temp.ac_v('uo'), 'owner'::varchar), 'T03: a 110 owner decision lost its decider or kind';
  ASSERT (SELECT (decided_by, approver_kind, decided_as) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_override'))
       = ROW(pg_temp.ac_v('ux'), 'owner'::varchar, 'admin_override'::varchar), 'T03: a 110 override was not kept';

  -- Audited, once per organization moved.
  ASSERT (SELECT count(*) FROM audit_log WHERE action = 'services_approval_chain_split') - (SELECT n FROM ac_audit_before) = 3,
    'T03: the service split was not audited once for each organization';
  ASSERT (SELECT count(*) FROM audit_log WHERE action = 'service_request_steps_recorded') = 3,
    'T03: the steps were not audited once for each organization';
  ASSERT (SELECT (new_values ->> 'it_only_to_it')::int FROM audit_log
           WHERE action = 'services_approval_chain_split' AND organization_id = pg_temp.ac_v('org')
           ORDER BY created_at DESC LIMIT 1) = 1, 'T03: the audit row miscounts it_only';
  ASSERT (SELECT (new_values ->> 'steps')::int FROM audit_log
           WHERE action = 'service_request_steps_recorded' AND organization_id = pg_temp.ac_v('org')
           ORDER BY created_at DESC LIMIT 1) = 5, 'T03: the audit row miscounts the steps of the main organization';
  RAISE NOTICE 'T03 passed (services split, waiting requests given their step, 110 rows kept, audited)';
END $$;

-- ===========================================================================
-- T04: 115 again changes nothing
-- ===========================================================================
CREATE TEMP TABLE ac_before AS
  SELECT (SELECT string_agg(format('%s:%s:%s', id, request_handling, approval_chain), ',' ORDER BY id) FROM services) AS svc,
         (SELECT string_agg(format('%s:%s:%s:%s:%s:%s', id, request_id, approver_kind, approver_id, route_reason, decided_by), ',' ORDER BY id) FROM request_approvals) AS steps,
         (SELECT count(*) FROM audit_log) AS audits;

\set item_links_outer_txn 1
\ir ../migrations/115_approval_chain.sql
\unset item_links_outer_txn

DO $$
BEGIN
  ASSERT (SELECT svc FROM ac_before) = (SELECT string_agg(format('%s:%s:%s', id, request_handling, approval_chain), ',' ORDER BY id) FROM services),
    'T04: a second run changed services';
  ASSERT (SELECT steps FROM ac_before) = (SELECT string_agg(format('%s:%s:%s:%s:%s:%s', id, request_id, approver_kind, approver_id, route_reason, decided_by), ',' ORDER BY id) FROM request_approvals),
    'T04: a second run changed the steps';
  ASSERT (SELECT audits FROM ac_before) = (SELECT count(*) FROM audit_log), 'T04: a second run wrote audit rows';
  RAISE NOTICE 'T04 passed (115 runs again and changes nothing)';
END $$;

ROLLBACK;
