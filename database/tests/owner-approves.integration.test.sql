-- Integration test: the owner approves, IT does the work.
--
--   T01  services.request_handling (who fulfils): default it_fulfils, CHECK
--        refuses anything else, the older values included.
--   T02  catalog_item_owner: fits a person and a catalog item only, one per
--        item, and a hard-deleted catalog item takes its links with it.
--   T03  request_approvals.decided_as takes only the known values; a
--        request's requester is a person and is required; the person cannot
--        be hard-deleted while a request points at them (RESTRICT), so the
--        request keeps its requester.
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

CREATE TEMP TABLE oa_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.oa_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM oa_fx WHERE k = p_k $$;

DO $$
DECLARE o uuid; o2 uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('owner approves test') RETURNING id INTO o;
  INSERT INTO organizations (name) VALUES ('owner approves other') RETURNING id INTO o2;
  INSERT INTO oa_fx VALUES ('org', o), ('org2', o2);
END $$;

-- ===========================================================================
-- T01: request_handling (on the service)
-- ===========================================================================
DO $$
DECLARE v_svc uuid;
BEGIN
  INSERT INTO services (organization_id, name) VALUES (pg_temp.oa_v('org'), 'T01 service') RETURNING id INTO v_svc;
  ASSERT (SELECT request_handling FROM services WHERE id = v_svc) = 'it_fulfils',
    'T01: the default is not it_fulfils';
  UPDATE services SET request_handling = 'owner_fulfils' WHERE id = v_svc;
  BEGIN
    UPDATE services SET request_handling = 'manager_approves' WHERE id = v_svc;
    RAISE EXCEPTION 'T01: an unknown request_handling was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE services SET request_handling = 'owner_approves' WHERE id = v_svc;
    RAISE EXCEPTION 'T01: an older request_handling value was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE services SET request_handling = NULL WHERE id = v_svc;
    RAISE EXCEPTION 'T01: a null request_handling was accepted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  DELETE FROM services WHERE id = v_svc;
  RAISE NOTICE 'T01 passed (request_handling default and CHECK)';
END $$;

-- ===========================================================================
-- T02: catalog_item_owner
-- ===========================================================================
DO $$
DECLARE v_ci uuid; v_c1 uuid; v_c2 uuid; v_asset uuid; v_refused int := 0;
BEGIN
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (pg_temp.oa_v('org'), 'T02 item', 'service_request') RETURNING id INTO v_ci;
  v_c1 := pg_temp.t_person(pg_temp.oa_v('org'), 'Owner One');
  v_c2 := pg_temp.t_person(pg_temp.oa_v('org'), 'Owner Two');
  INSERT INTO assets (organization_id, name) VALUES (pg_temp.oa_v('org'), 'T02 asset') RETURNING id INTO v_asset;

  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (pg_temp.oa_v('org'), 'catalog_item', v_ci, 'contact', v_c1, 'catalog_item_owner');

  BEGIN  -- a second owner
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (pg_temp.oa_v('org'), 'catalog_item', v_ci, 'contact', v_c2, 'catalog_item_owner');
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1;
  END;
  BEGIN  -- the role on an asset
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (pg_temp.oa_v('org'), 'asset', v_asset, 'contact', v_c2, 'catalog_item_owner');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1;
  END;
  BEGIN  -- a catalog item of another organization
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (pg_temp.oa_v('org2'), 'catalog_item', v_ci, 'contact', v_c2, 'catalog_item_owner');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1;
  END;
  ASSERT v_refused = 3, format('T02: refused %s of 3 bad links', v_refused);

  DELETE FROM catalog_items WHERE id = v_ci;
  ASSERT NOT EXISTS (SELECT 1 FROM item_links WHERE a_type = 'catalog_item' AND a_id = v_ci),
    'T02: a hard-deleted catalog item kept its links';
  RAISE NOTICE 'T02 passed (catalog_item_owner fits, one per item, forgotten on delete)';
END $$;

-- ===========================================================================
-- T03: decided_as; the requester is a person
-- ===========================================================================
DO $$
DECLARE v_c uuid; v_u uuid; v_ci uuid; v_sr uuid;
BEGIN
  v_c := pg_temp.t_person(pg_temp.oa_v('org'), 'T03 requester');
  v_u := pg_temp.t_account(v_c, 't03@oa.example');
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (pg_temp.oa_v('org'), 'T03 item', 'service_request') RETURNING id INTO v_ci;
  -- The requester is a person.
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id) VALUES (pg_temp.oa_v('org'), v_c, v_ci) RETURNING id INTO v_sr;
  INSERT INTO request_approvals (request_id, approver_id, decision, decided_as) VALUES (v_sr, v_u, 'approved', 'owner');
  INSERT INTO request_approvals (request_id, approver_id, decision, decided_as) VALUES (v_sr, v_u, 'approved', 'admin_override');
  BEGIN
    INSERT INTO request_approvals (request_id, approver_id, decision, decided_as) VALUES (v_sr, v_u, 'approved', 'boss');
    RAISE EXCEPTION 'T03: an unknown decided_as was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO service_requests (organization_id, requester_id, catalog_item_id) VALUES (pg_temp.oa_v('org'), NULL, v_ci);
    RAISE EXCEPTION 'T03: a request with no requester was accepted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  -- The requester cannot be hard-deleted under the request.
  BEGIN
    DELETE FROM accounts WHERE id = v_u;
    RAISE EXCEPTION 'T03: an account that decided a step was hard-deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  DELETE FROM request_approvals WHERE request_id = v_sr;
  DELETE FROM accounts WHERE id = v_u;
  BEGIN
    DELETE FROM people WHERE id = v_c;
    RAISE EXCEPTION 'T03: the requester of a request was hard-deleted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  ASSERT (SELECT requester_id FROM service_requests WHERE id = v_sr) = v_c,
    'T03: the request lost its requester';
  RAISE NOTICE 'T03 passed (decided_as CHECK; requester is a person, required, kept)';
END $$;

ROLLBACK;
