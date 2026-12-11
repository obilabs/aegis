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
--        Also: each waiting request gets its chain recorded (catalog item,
--        else service, else organization default); catalog_items
--        requires_approval false -> approval_chain none, true -> NULL, then
--        the column is dropped (audited); legacy request_approvals rows are
--        made to fit (a 'pending' row superseded and a fresh step added, two
--        undecided rows -> the newest kept, 'Approve' -> approved); a
--        manager without an account -> IT (manager_left); a catalog item
--        with no application uses the organization default
--   T04  115 runs again and changes nothing, even after the service and the
--        catalog item settings change: submitted requests keep their chain
--   T05  contacts.reports_to_id trigger: refuses self, a loop, a manager in
--        another organization, a deleted new manager; an unchanged deleted
--        manager stays; existing bad lines are counted (no names) and stop
--        the migration; request_approvals(decided_by) is indexed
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
  c3x uuid; c3l uuid; k_noapp uuid; k_noappr uuid;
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
  -- Catalog items with no application: one asking for approval, one not.
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (o, 'No app item', 'service_request') RETURNING id INTO k_noapp;
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (o, 'No approval item', 'service_request') RETURNING id INTO k_noappr;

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
  -- A worker whose manager has no account (left).
  INSERT INTO contacts (organization_id, first_name) VALUES (o3, 'Gone3') RETURNING id INTO c3x;
  INSERT INTO contacts (organization_id, first_name, reports_to_id) VALUES (o3, 'Left3', c3x) RETURNING id INTO c3l;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o3, 'left3@ac.example', c3l);
  INSERT INTO services (organization_id, name) VALUES (o3, 'Svc3') RETURNING id INTO s3;
  INSERT INTO applications (organization_id, service_id, name) VALUES (o3, s3, 'App3') RETURNING id INTO a3;
  INSERT INTO catalog_items (organization_id, name, item_type, application_id) VALUES (o3, 'Item3', 'service_request', a3) RETURNING id INTO k3;
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o3, 'contact', c3m, 'service', s3, 'service_owner');

  INSERT INTO ac_fx VALUES
    ('org', o), ('org2', o2), ('org3', o3),
    ('ca', ca), ('cm', cm), ('co', co), ('ua', ua), ('um', um), ('uo', uo), ('ui', ui), ('ux', ux),
    ('s_def', s_def), ('s_it', s_it), ('s_hand', s_hand), ('s_none', s_none),
    ('k_def', k_def), ('k_it', k_it), ('k_hand', k_hand), ('k_none', k_none), ('k_own', k_own),
    ('c2', c2), ('k2', k2), ('c3a', c3a), ('c3n', c3n), ('u3m', u3m), ('k3', k3),
    ('c3l', c3l), ('k_noapp', k_noapp), ('k_noappr', k_noappr), ('cx', cx), ('ci_c', ci_c), ('o2c', c2);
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
-- Catalog items as 114 left them: requires_approval, no approval_chain.
ALTER TABLE catalog_items ADD COLUMN requires_approval boolean DEFAULT true;
UPDATE catalog_items SET approval_chain = NULL;
UPDATE catalog_items SET requires_approval = false WHERE id = pg_temp.ac_v('k_noappr');
-- request_approvals before the checks: any decision text, several undecided rows.
ALTER TABLE request_approvals DROP CONSTRAINT request_approvals_decision_check;
DROP INDEX request_approvals_one_waiting;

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
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (pg_temp.ac_v('org3'), pg_temp.ac_v('c3l'), pg_temp.ac_v('k3'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_left', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_noapp'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_noapp', v_sr);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_noappr'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_noappr', v_sr);

  -- Legacy rows: an undecided 'pending' row from before 115; two undecided
  -- steps of one request; a decision spelled 'Approve'.
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_legacy', v_sr);
  INSERT INTO request_approvals (request_id, approver_id, decision) VALUES (v_sr, pg_temp.ac_v('uo'), 'pending');
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'pending_approval') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_two', v_sr);
  INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id, route_reason, created_at)
    VALUES (v_sr, 1, 'owner', pg_temp.ac_v('uo'), 'service_owner', now() - interval '1 hour');
  INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id, route_reason)
    VALUES (v_sr, 1, 'manager', pg_temp.ac_v('um'), 'manager');
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, status)
    VALUES (o, pg_temp.ac_v('ca'), pg_temp.ac_v('k_def'), 'approved') RETURNING id INTO v_sr;
  INSERT INTO ac_fx VALUES ('r_mapped', v_sr);
  INSERT INTO request_approvals (request_id, approver_id, decision, decided_at, decided_as)
    VALUES (v_sr, pg_temp.ac_v('uo'), 'Approve', now(), 'owner');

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
 WHERE request_id IN (pg_temp.ac_v('r_done'), pg_temp.ac_v('r_override'), pg_temp.ac_v('r_legacy'), pg_temp.ac_v('r_mapped'));
UPDATE service_requests SET approval_chain = NULL
 WHERE organization_id IN (pg_temp.ac_v('org'), pg_temp.ac_v('org2'), pg_temp.ac_v('org3'));

CREATE TEMP TABLE ac_audit_before AS
  SELECT (SELECT count(*) FROM audit_log WHERE action = 'services_approval_chain_split') AS n,
         (SELECT count(*) FROM audit_log WHERE action = 'service_request_steps_recorded') AS steps,
         (SELECT count(*) FROM audit_log WHERE action = 'catalog_items_approval_chain_set') AS items;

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
  ASSERT pg_temp.ac_step('r_left') = '1/it/-/manager_left', format('T03: r_left %s', pg_temp.ac_step('r_left'));
  -- No application: the organization default (the service owner); no owner, so IT.
  ASSERT pg_temp.ac_step('r_noapp') = '1/it/-/no_owner', format('T03: r_noapp %s', pg_temp.ac_step('r_noapp'));
  ASSERT pg_temp.ac_step('r_noappr') = '1/it/-/it_setting', format('T03: r_noappr %s', pg_temp.ac_step('r_noappr'));

  -- The chain each waiting request follows is recorded on it.
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_owner')) = 'service_owner', 'T03: r_owner chain';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_it')) = 'it', 'T03: r_it chain';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_mgr')) = 'manager_then_owner', 'T03: r_mgr chain';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_noapp')) = 'service_owner', 'T03: r_noapp chain';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_noappr')) = 'none', 'T03: r_noappr chain';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_done')) IS NULL, 'T03: a request not waiting got a chain';

  -- Catalog items: requires_approval moved to approval_chain and dropped.
  ASSERT (SELECT approval_chain FROM catalog_items WHERE id = pg_temp.ac_v('k_noappr')) = 'none', 'T03: requires_approval false is not none';
  ASSERT NOT EXISTS (SELECT 1 FROM catalog_items WHERE organization_id = pg_temp.ac_v('org') AND id <> pg_temp.ac_v('k_noappr') AND approval_chain IS NOT NULL),
    'T03: requires_approval true did not become the service setting (NULL)';
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'catalog_items' AND column_name = 'requires_approval'),
    'T03: catalog_items.requires_approval was not dropped';
  ASSERT (SELECT new_values FROM audit_log WHERE action = 'catalog_items_approval_chain_set' AND organization_id = pg_temp.ac_v('org')
           ORDER BY created_at DESC LIMIT 1)
       = '{"migration": "115_approval_chain", "requires_approval_false_to_none": 1, "requires_approval_true_to_service_setting": 6}'::jsonb,
    'T03: the catalog item move was not audited with its counts';
  ASSERT (SELECT count(*) FROM audit_log WHERE action = 'catalog_items_approval_chain_set') - (SELECT items FROM ac_audit_before) >= 3,
    'T03: the catalog item move was not audited for each organization';

  -- Legacy rows made to fit.
  ASSERT (SELECT decision FROM request_approvals WHERE request_id = pg_temp.ac_v('r_legacy') AND approver_kind IS NULL) = 'superseded',
    'T03: a legacy pending row was not superseded';
  ASSERT pg_temp.ac_step('r_legacy') = format('1/owner/%s/service_owner', pg_temp.ac_v('uo')), format('T03: r_legacy %s', pg_temp.ac_step('r_legacy'));
  ASSERT pg_temp.ac_step('r_two') = format('1/manager/%s/manager', pg_temp.ac_v('um')), format('T03: r_two kept %s, not the newest', pg_temp.ac_step('r_two'));
  ASSERT (SELECT count(*) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_two') AND decision = 'superseded') = 1,
    'T03: the older undecided row was not superseded';
  ASSERT (SELECT decision FROM request_approvals WHERE request_id = pg_temp.ac_v('r_mapped')) = 'approved', 'T03: Approve was not mapped to approved';

  -- Left alone.
  ASSERT pg_temp.ac_step('r_has') = format('1/manager/%s/manager', pg_temp.ac_v('um')), 'T03: a waiting step was replaced';
  ASSERT (SELECT count(*) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_has')) = 1, 'T03: a second step was added';
  ASSERT (SELECT count(*) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_done')) = 1, 'T03: an approved request got a step';
  ASSERT NOT EXISTS (SELECT 1 FROM service_requests sr WHERE sr.status = 'pending_approval'
                      AND NOT EXISTS (SELECT 1 FROM request_approvals ra WHERE ra.request_id = sr.id AND ra.decision IS NULL)),
    'T03: a waiting request has no step';
  ASSERT (SELECT count(*) FROM service_requests WHERE status = 'pending_approval'
           AND organization_id IN (pg_temp.ac_v('org'), pg_temp.ac_v('org2'), pg_temp.ac_v('org3'))) = 14,
    'T03: the migration changed a request''s status';

  -- 110 rows: who decided, and as what.
  ASSERT (SELECT (decided_by, approver_kind) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_done'))
       = ROW(pg_temp.ac_v('uo'), 'owner'::varchar), 'T03: a 110 owner decision lost its decider or kind';
  ASSERT (SELECT (decided_by, approver_kind, decided_as) FROM request_approvals WHERE request_id = pg_temp.ac_v('r_override'))
       = ROW(pg_temp.ac_v('ux'), 'owner'::varchar, 'admin_override'::varchar), 'T03: a 110 override was not kept';

  -- Audited, once per organization moved.
  ASSERT (SELECT count(*) FROM audit_log WHERE action = 'services_approval_chain_split') - (SELECT n FROM ac_audit_before) = 3,
    'T03: the service split was not audited once for each organization';
  ASSERT (SELECT count(*) FROM audit_log WHERE action = 'service_request_steps_recorded') - (SELECT steps FROM ac_audit_before) = 3,
    'T03: the steps were not audited once for each organization';
  ASSERT (SELECT (new_values ->> 'it_only_to_it')::int FROM audit_log
           WHERE action = 'services_approval_chain_split' AND organization_id = pg_temp.ac_v('org')
           ORDER BY created_at DESC LIMIT 1) = 1, 'T03: the audit row miscounts it_only';
  ASSERT (SELECT (new_values ->> 'steps')::int FROM audit_log
           WHERE action = 'service_request_steps_recorded' AND organization_id = pg_temp.ac_v('org')
           ORDER BY created_at DESC LIMIT 1) = 8, 'T03: the audit row miscounts the steps of the main organization';
  RAISE NOTICE 'T03 passed (services split, waiting requests given their step, 110 rows kept, audited)';
END $$;

-- ===========================================================================
-- T04: 115 again changes nothing
-- ===========================================================================
-- The settings change after the requests were submitted.
UPDATE services SET approval_chain = 'none' WHERE id = pg_temp.ac_v('s_def');
UPDATE catalog_items SET approval_chain = 'none' WHERE id = pg_temp.ac_v('k_it');
UPDATE organizations SET settings = '{"request_approval_chain": "it"}' WHERE id = pg_temp.ac_v('org3');

CREATE TEMP TABLE ac_before AS
  SELECT (SELECT string_agg(format('%s:%s:%s', id, request_handling, approval_chain), ',' ORDER BY id) FROM services) AS svc,
         (SELECT string_agg(format('%s:%s', id, approval_chain), ',' ORDER BY id) FROM service_requests) AS chains,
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
  ASSERT (SELECT chains FROM ac_before) = (SELECT string_agg(format('%s:%s', id, approval_chain), ',' ORDER BY id) FROM service_requests),
    'T04: a second run changed a request''s recorded chain';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_owner')) = 'service_owner',
    'T04: a submitted request followed its service''s new setting';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_it')) = 'it',
    'T04: a submitted request followed its catalog item''s new setting';
  ASSERT (SELECT approval_chain FROM service_requests WHERE id = pg_temp.ac_v('r_mgr')) = 'manager_then_owner',
    'T04: a submitted request followed the new organization default';
  RAISE NOTICE 'T04 passed (115 runs again and changes nothing)';
END $$;

-- ===========================================================================
-- T05: contacts.reports_to_id
-- ===========================================================================
DO $$
DECLARE
  v_refused int := 0; v_msg text; o uuid := pg_temp.ac_v('org');
  ca uuid := pg_temp.ac_v('ca'); cm uuid := pg_temp.ac_v('cm'); cx uuid := pg_temp.ac_v('cx'); cdel uuid;
BEGIN
  -- Ada reports to Mia.
  BEGIN UPDATE contacts SET reports_to_id = ca WHERE id = ca;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; v_msg := SQLERRM; END;
  ASSERT v_msg = 'A person cannot be their own manager', format('T05: self refused with %s', v_msg);
  BEGIN UPDATE contacts SET reports_to_id = ca WHERE id = cm;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; v_msg := SQLERRM; END;
  ASSERT v_msg LIKE 'That person reports to this one%', format('T05: loop refused with %s', v_msg);
  -- A longer loop: Ivy reports to Ada; Mia to Ivy would close Mia > Ada > Ivy > Mia.
  UPDATE contacts SET reports_to_id = ca WHERE id = cx;
  BEGIN UPDATE contacts SET reports_to_id = cx WHERE id = cm;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE contacts SET reports_to_id = pg_temp.ac_v('o2c') WHERE id = ca;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; v_msg := SQLERRM; END;
  ASSERT v_msg = 'Manager not found in this organization', format('T05: another organization refused with %s', v_msg);
  INSERT INTO contacts (organization_id, first_name, is_deleted) VALUES (o, 'Former', true) RETURNING id INTO cdel;
  BEGIN UPDATE contacts SET reports_to_id = cdel WHERE id = cx;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN INSERT INTO contacts (organization_id, first_name, reports_to_id) VALUES (o, 'New', cdel);
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 6, format('T05: expected 6 refusals, got %s', v_refused);

  -- A manager deleted since stays; saving the person with the same manager works.
  UPDATE contacts SET is_deleted = true WHERE id = cm;
  UPDATE contacts SET reports_to_id = cm, first_name = 'Ada' WHERE id = ca;
  UPDATE contacts SET is_deleted = false WHERE id = cm;

  -- Lines that break the rule already: counted, no names, and 115 stops.
  ALTER TABLE contacts DISABLE TRIGGER contacts_reports_to_check;
  UPDATE contacts SET reports_to_id = cm WHERE id = pg_temp.ac_v('ci_c');
  UPDATE contacts SET reports_to_id = pg_temp.ac_v('ci_c') WHERE id = cm;      -- Cat <> Mia loop
  UPDATE contacts SET reports_to_id = pg_temp.ac_v('o2c') WHERE id = pg_temp.ac_v('co');
  UPDATE contacts SET reports_to_id = pg_temp.ac_v('c3n') WHERE id = pg_temp.ac_v('c3n');  -- the manager is the requester
  ALTER TABLE contacts ENABLE TRIGGER contacts_reports_to_check;
  v_msg := NULL;
  BEGIN PERFORM public.contacts_reporting_check();
  EXCEPTION WHEN raise_exception THEN v_msg := SQLERRM; END;
  ASSERT v_msg LIKE '%: 1 contacts are their own manager, % are in a reporting loop, 1 have a manager in another organization.%',
    format('T05: existing lines reported as %s', v_msg);
  -- Mia and Cat are in the loop (Ada and Ivy only report up into it).
  ASSERT v_msg LIKE '%, 2 are in a reporting loop,%', format('T05: loop count in %s', v_msg);
  ASSERT v_msg NOT LIKE '%Mia%' AND v_msg NOT LIKE '%Cat%' AND v_msg NOT LIKE '%Loner3%', 'T05: the message names a person';

  ASSERT EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'request_approvals_decided_by_idx'),
    'T05: request_approvals(decided_by) has no index';
  RAISE NOTICE 'T05 passed (reporting lines: no self, no loop, same organization; existing data checked)';
END $$;

ROLLBACK;
