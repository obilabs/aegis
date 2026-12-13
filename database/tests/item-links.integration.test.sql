-- Integration test: item_links.
--
-- The ends of a link are polymorphic, so no foreign key protects them; a
-- trigger does. These tests check the trigger really refuses what it should
-- (a link across organizations, across client companies, to an item that does
-- not exist, to a type with no table) and accepts a valid link, that every
-- added or removed link reaches the audit log with its actor, and that
-- hard-deleting an item takes its links with it. T09-T13 cover people roles
-- and the pairs they fit, a vendor's expert on a client's item, one service
-- owner, a departed person's roles staying, asset ownership, and
-- credentials.company_id not cascading.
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

CREATE TEMP TABLE il_fx (k text PRIMARY KEY, v uuid);

DO $$
DECLARE
  o uuid; o2 uuid; ca uuid; cb uuid; u uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('item links test') RETURNING id INTO o;
  INSERT INTO organizations (name) VALUES ('item links other org') RETURNING id INTO o2;
  u := pg_temp.t_account(pg_temp.t_person(o, 'Lin', 'links-tech@item-links-test.example'),
                         'links-tech@item-links-test.example');
  INSERT INTO companies (organization_id, name) VALUES (o, 'Client A') RETURNING id INTO ca;
  INSERT INTO companies (organization_id, name) VALUES (o, 'Client B') RETURNING id INTO cb;

  INSERT INTO il_fx VALUES ('org', o), ('org2', o2), ('user', u), ('ca', ca), ('cb', cb);
  WITH x AS (INSERT INTO assets (organization_id, name, company_id) VALUES (o, 'srv-a', ca) RETURNING id)
    INSERT INTO il_fx SELECT 'asset_a', id FROM x;
  WITH x AS (INSERT INTO assets (organization_id, name) VALUES (o, 'srv-own') RETURNING id)
    INSERT INTO il_fx SELECT 'asset_own', id FROM x;
  WITH x AS (INSERT INTO credentials (organization_id, name, company_id) VALUES (o, 'admin-a', ca) RETURNING id)
    INSERT INTO il_fx SELECT 'cred_a', id FROM x;
  WITH x AS (INSERT INTO credentials (organization_id, name, company_id) VALUES (o, 'admin-b', cb) RETURNING id)
    INSERT INTO il_fx SELECT 'cred_b', id FROM x;
  WITH x AS (INSERT INTO credentials (organization_id, name) VALUES (o2, 'elsewhere') RETURNING id)
    INSERT INTO il_fx SELECT 'cred_other_org', id FROM x;
END $$;

CREATE FUNCTION il_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM il_fx WHERE k = p_k $$;

-- Insert a link in canonical order, the way lib/item-links.ts does.
CREATE FUNCTION il_insert(p_org uuid, x_type text, x_id uuid, y_type text, y_id uuid, p_role text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE v_id uuid;
BEGIN
  IF (x_type COLLATE "C") < (y_type COLLATE "C") OR (x_type = y_type AND x_id < y_id) THEN
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (p_org, x_type, x_id, y_type, y_id, p_role) RETURNING id INTO v_id;
  ELSE
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (p_org, y_type, y_id, x_type, x_id, p_role) RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END $$;

-- Returns the error message, or NULL if the insert was accepted.
CREATE FUNCTION il_try(p_org uuid, x_type text, x_id uuid, y_type text, y_id uuid)
RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM il_insert(p_org, x_type, x_id, y_type, y_id);
  RETURN NULL;
EXCEPTION WHEN integrity_constraint_violation OR check_violation THEN
  RETURN SQLERRM;
END $$;

-- ===========================================================================
-- T01: a valid link is accepted, its company is taken from the ends, and the
--      organization's own item may link to a client's item.
-- ===========================================================================
DO $$
DECLARE v_id uuid; v_row item_links;
BEGIN
  v_id := il_insert(il_v('org'), 'credential', il_v('cred_a'), 'asset', il_v('asset_a'), 'admin_login');
  SELECT * INTO v_row FROM item_links WHERE id = v_id;
  ASSERT v_row.a_type = 'asset' AND v_row.b_type = 'credential', 'T01: not stored in canonical order';
  ASSERT v_row.company_id = il_v('ca'), 'T01: company_id was not taken from the ends';

  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_b'));
  SELECT * INTO v_row FROM item_links WHERE id = v_id;
  ASSERT v_row.company_id = il_v('cb'), 'T01: an own item linked to a client item should carry the client';
  RAISE NOTICE 'T01 passed (valid links accepted)';
END $$;

-- ===========================================================================
-- T02: a link across organizations is refused, whichever org the row claims.
-- ===========================================================================
DO $$
DECLARE v_err text;
BEGIN
  v_err := il_try(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_other_org'));
  ASSERT v_err IS NOT NULL, 'T02: a link to another organization''s credential was accepted';
  ASSERT v_err LIKE '%organization%', format('T02: wrong reason: %s', v_err);

  v_err := il_try(il_v('org2'), 'asset', il_v('asset_own'), 'credential', il_v('cred_other_org'));
  ASSERT v_err IS NOT NULL, 'T02: a link claiming the other organization was accepted';
  RAISE NOTICE 'T02 passed (cross-organization link refused)';
END $$;

-- ===========================================================================
-- T03: a link between two different client companies is refused.
-- ===========================================================================
DO $$
DECLARE v_err text;
BEGIN
  v_err := il_try(il_v('org'), 'asset', il_v('asset_a'), 'credential', il_v('cred_b'));
  ASSERT v_err IS NOT NULL, 'T03: a Client A asset was linked to a Client B credential';
  ASSERT v_err LIKE '%different client companies%', format('T03: wrong reason: %s', v_err);
  RAISE NOTICE 'T03 passed (cross-company link refused)';
END $$;

-- ===========================================================================
-- T04: missing ends, types without a table, self links and the wrong order
--      are all refused.
-- ===========================================================================
DO $$
DECLARE v_err text; v_refused boolean := false;
BEGIN
  v_err := il_try(il_v('org'), 'asset', il_v('asset_own'), 'credential', gen_random_uuid());
  ASSERT v_err LIKE '%does not exist%', format('T04: link to a missing credential: %s', v_err);

  v_err := il_try(il_v('org'), 'asset', il_v('asset_own'), 'system', gen_random_uuid());
  ASSERT v_err LIKE '%not supported yet%', format('T04: link to a system: %s', v_err);

  v_err := il_try(il_v('org'), 'asset', il_v('asset_own'), 'asset', il_v('asset_own'));
  ASSERT v_err IS NOT NULL, 'T04: an item was linked to itself';

  v_err := il_try(il_v('org'), 'asset', il_v('asset_own'), 'vendor', gen_random_uuid());
  ASSERT v_err IS NOT NULL, 'T04: a type outside the list was accepted';

  BEGIN
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id)
      VALUES (il_v('org'), 'credential', il_v('cred_a'), 'asset', il_v('asset_a'));
  EXCEPTION WHEN check_violation THEN v_refused := true;
  END;
  ASSERT v_refused, 'T04: a link stored in the wrong order was accepted';
  RAISE NOTICE 'T04 passed (invalid ends refused)';
END $$;

-- ===========================================================================
-- T05: adding and removing a link are audited, with the actor the
--      application set, and the audit chain still verifies.
-- ===========================================================================
DO $$
DECLARE
  v_before bigint; v_id uuid; v_add audit_logs; v_del audit_logs; v_ok boolean; v_reason text;
BEGIN
  SELECT checked_rows INTO v_before FROM verify_audit_logs_chain();
  PERFORM set_config('aegis.actor_user_id', il_v('user')::text, true);
  PERFORM set_config('aegis.actor_ip', '203.0.113.5', true);

  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_a'), 'audited');
  DELETE FROM item_links WHERE id = v_id;

  SELECT * INTO v_add FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.add';
  SELECT * INTO v_del FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.remove';
  ASSERT v_add.id IS NOT NULL, 'T05: adding a link wrote no audit row';
  ASSERT v_del.id IS NOT NULL, 'T05: removing a link wrote no audit row';
  ASSERT v_add.actor_id = il_v('user') AND v_add.actor_type = 'account', 'T05: the add does not name the actor';
  ASSERT v_add.actor_ip = '203.0.113.5'::inet, 'T05: the add lost the actor IP';
  ASSERT v_add.changes_after->>'role' = 'audited', 'T05: the add payload lost the link';
  ASSERT v_del.changes_before->>'b_id' = il_v('cred_a')::text, 'T05: the remove payload lost the link';
  ASSERT v_add.hash_version = 1 AND v_add.record_hash IS NOT NULL, 'T05: the audit row is not chained';

  SELECT ok, first_break_reason INTO v_ok, v_reason FROM verify_audit_logs_chain();
  ASSERT v_ok, format('T05: link audit rows broke the chain: %s', v_reason);
  ASSERT (SELECT checked_rows FROM verify_audit_logs_chain()) = v_before + 2, 'T05: the link rows are not on the chain';

  -- An actor IP that is not an address is dropped, not a failed write.
  PERFORM set_config('aegis.actor_ip', 'not-an-ip', true);
  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_a'), 'bad-ip');
  ASSERT (SELECT actor_ip FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.add') IS NULL,
    'T05: a malformed actor IP was stored';
  DELETE FROM item_links WHERE id = v_id;
  PERFORM set_config('aegis.actor_ip', '203.0.113.5', true);

  -- No actor set: recorded as the system, not dropped.
  PERFORM set_config('aegis.actor_user_id', '', true);
  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_a'), 'system-made');
  ASSERT (SELECT actor_type FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.add') = 'system',
    'T05: a link added without an actor was not recorded as system';
  RAISE NOTICE 'T05 passed (links audited)';
END $$;

-- ===========================================================================
-- T06: hard-deleting an item removes its links (what ON DELETE CASCADE did on
--      the old tables), and the removal is audited.
-- ===========================================================================
DO $$
DECLARE v_cred uuid; v_id uuid; v_n int;
BEGIN
  INSERT INTO credentials (organization_id, name) VALUES (il_v('org'), 'temp') RETURNING id INTO v_cred;
  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', v_cred);
  DELETE FROM credentials WHERE id = v_cred;
  SELECT count(*) INTO v_n FROM item_links WHERE id = v_id;
  ASSERT v_n = 0, 'T06: the link outlived its credential';
  ASSERT EXISTS (SELECT 1 FROM audit_logs WHERE target_id = v_id::text AND action = 'item_link.remove'),
    'T06: the cascaded removal was not audited';
  RAISE NOTICE 'T06 passed (hard delete removes links)';
END $$;

-- ===========================================================================
-- T07: the old link tables are gone; one mechanism, not two.
-- ===========================================================================
DO $$
DECLARE v_left text;
BEGIN
  SELECT string_agg(t, ', ') INTO v_left
    FROM unnest(ARRAY['asset_contacts', 'contact_credentials', 'certificate_assets', 'credential_links',
                      'ticket_assets', 'ticket_document_links', 'ticket_kb_links', 'recurring_ticket_assets',
                      'project_documents', 'asset_credentials', 'asset_documents',
                      'asset_tickets']) t
   WHERE to_regclass('public.' || t) IS NOT NULL;
  ASSERT v_left IS NULL, format('T07: old link tables still exist: %s', v_left);
  RAISE NOTICE 'T07 passed (old link tables dropped)';
END $$;

-- Tickets the people-role tests link to.
DO $$
DECLARE t1 uuid;
BEGIN
  INSERT INTO tickets (organization_id, subject) VALUES (il_v('org'), 'links ticket 1') RETURNING id INTO t1;
  INSERT INTO il_fx VALUES ('t1', t1);
END $$;

-- ===========================================================================
-- T09: people roles fit only their pairs; other roles stay
--      free text; `application` is an item type.
-- ===========================================================================
DO $$
DECLARE
  v_svc uuid; v_app uuid; v_loc uuid; v_pat uuid; v_t uuid; v_err text; v_id uuid;
BEGIN
  INSERT INTO services (organization_id, name) VALUES (il_v('org'), 'Roles service') RETURNING id INTO v_svc;
  INSERT INTO applications (organization_id, name, service_id) VALUES (il_v('org'), 'Roles app', v_svc) RETURNING id INTO v_app;
  INSERT INTO locations (organization_id, name, type) VALUES (il_v('org'), 'Roles site', 'site') RETURNING id INTO v_loc;
  v_pat := pg_temp.t_person(il_v('org'), 'Pat');
  INSERT INTO il_fx VALUES ('svc', v_svc), ('app', v_app), ('loc', v_loc), ('pat', v_pat);
  SELECT v INTO v_t FROM il_fx WHERE k = 't1';

  PERFORM il_insert(il_v('org'), 'asset', il_v('asset_own'), 'contact', v_pat, 'owner');
  PERFORM il_insert(il_v('org'), 'asset', il_v('asset_own'), 'contact', v_pat, 'sme');
  PERFORM il_insert(il_v('org'), 'service', v_svc, 'contact', v_pat, 'service_owner');
  PERFORM il_insert(il_v('org'), 'location', v_loc, 'contact', v_pat, 'site_contact');

  -- A people role on a pair it does not fit is refused.
  BEGIN
    PERFORM il_insert(il_v('org'), 'ticket', v_t, 'contact', v_pat, 'owner');
    v_err := NULL;
  EXCEPTION WHEN integrity_constraint_violation THEN v_err := SQLERRM;
  END;
  ASSERT v_err LIKE '%owner role%', format('T09: owner on a ticket was not refused: %s', v_err);
  BEGIN
    PERFORM il_insert(il_v('org'), 'asset', il_v('asset_own'), 'contact', v_pat, 'site_contact');
    v_err := NULL;
  EXCEPTION WHEN integrity_constraint_violation THEN v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL, 'T09: site_contact on an asset was accepted';
  BEGIN
    PERFORM il_insert(il_v('org'), 'asset', il_v('asset_own'), 'application', v_app, 'sme');
    v_err := NULL;
  EXCEPTION WHEN integrity_constraint_violation THEN v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL, 'T09: sme between two items (no contact) was accepted';

  -- Roles outside the list are free text.
  v_id := il_insert(il_v('org'), 'ticket', v_t, 'contact', v_pat, 'reported_by');
  ASSERT v_id IS NOT NULL, 'T09: a free-text role was refused';
  RAISE NOTICE 'T09 passed (people roles fit only their pairs; free-text roles unchanged)';
END $$;

-- ===========================================================================
-- T10: a vendor's person may be the expert on a client's item; another
--      client's person may not; the link takes the item's company.
-- ===========================================================================
DO $$
DECLARE
  v_vendor uuid; v_vc uuid; v_bc uuid; v_id uuid; v_err text; v_row item_links;
BEGIN
  INSERT INTO companies (organization_id, name, company_type) VALUES (il_v('org'), 'Imaging Vendor', 'vendor') RETURNING id INTO v_vendor;
  v_vc := pg_temp.t_person(il_v('org'), 'Vic', NULL, 'contact', v_vendor);
  v_bc := pg_temp.t_person(il_v('org'), 'Bea', NULL, 'contact', il_v('cb'));
  INSERT INTO il_fx VALUES ('vendor', v_vendor), ('vendor_contact', v_vc);

  v_id := il_insert(il_v('org'), 'asset', il_v('asset_a'), 'contact', v_vc, 'sme');
  SELECT * INTO v_row FROM item_links WHERE id = v_id;
  ASSERT v_row.company_id = il_v('ca'), 'T10: the expert link did not take the client''s company';

  BEGIN
    PERFORM il_insert(il_v('org'), 'asset', il_v('asset_a'), 'contact', v_bc, 'sme');
    v_err := NULL;
  EXCEPTION WHEN integrity_constraint_violation THEN v_err := SQLERRM;
  END;
  ASSERT v_err LIKE '%different client companies%', format('T10: client B''s person on client A''s asset: %s', v_err);

  -- Without a people role the vendor's person is still a different company.
  BEGIN
    PERFORM il_insert(il_v('org'), 'asset', il_v('asset_a'), 'contact', v_vc, 'reference');
    v_err := NULL;
  EXCEPTION WHEN integrity_constraint_violation THEN v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL, 'T10: the vendor exemption leaked to a free-text role';

  -- vendor_contact joins a company to its own person.
  PERFORM il_insert(il_v('org'), 'company', v_vendor, 'contact', v_vc, 'vendor_contact');
  BEGIN
    PERFORM il_insert(il_v('org'), 'company', v_vendor, 'contact', v_bc, 'vendor_contact');
    v_err := NULL;
  EXCEPTION WHEN integrity_constraint_violation THEN v_err := SQLERRM;
  END;
  ASSERT v_err IS NOT NULL, 'T10: another company''s person was made the vendor contact';
  RAISE NOTICE 'T10 passed (vendor expert on a client item; client people kept apart)';
END $$;

-- ===========================================================================
-- T11: one service owner per service; a departed person keeps the roles
--      they held (soft delete), a hard delete of the item removes them.
-- ===========================================================================
DO $$
DECLARE
  v_other uuid; v_refused boolean := false; v_n int;
BEGIN
  v_other := pg_temp.t_person(il_v('org'), 'Sam');
  BEGIN
    PERFORM il_insert(il_v('org'), 'service', il_v('svc'), 'contact', v_other, 'service_owner');
  EXCEPTION WHEN unique_violation THEN v_refused := true;
  END;
  ASSERT v_refused, 'T11: a service got a second service owner';
  -- The second person can still be its owner or expert.
  PERFORM il_insert(il_v('org'), 'service', il_v('svc'), 'contact', v_other, 'owner');
  PERFORM il_insert(il_v('org'), 'application', il_v('app'), 'contact', v_other, 'sme');

  UPDATE people SET deleted_at = now() WHERE id = il_v('pat');
  SELECT count(*) INTO v_n FROM item_links
   WHERE ((a_type = 'contact' AND a_id = il_v('pat')) OR (b_type = 'contact' AND b_id = il_v('pat')))
     AND role IN ('owner', 'sme', 'service_owner', 'site_contact');
  ASSERT v_n = 4, format('T11: a departed person kept %s of 4 roles', v_n);

  DELETE FROM applications WHERE id = il_v('app');
  SELECT count(*) INTO v_n FROM item_links WHERE a_type = 'application' AND a_id = il_v('app');
  ASSERT v_n = 0, 'T11: a hard-deleted application kept its links';
  DELETE FROM services WHERE id = il_v('svc');
  SELECT count(*) INTO v_n FROM item_links WHERE b_type = 'service' AND b_id = il_v('svc');
  ASSERT v_n = 0, 'T11: a hard-deleted service kept its links';
  RAISE NOTICE 'T11 passed (one service owner; departed people keep their roles)';
END $$;

-- ===========================================================================
-- T13: asset ownership rules, and companies with credentials or owned
--      assets cannot be deleted from under them.
-- ===========================================================================
DO $$
DECLARE
  v_asset uuid; v_co uuid; v_state text; v_con text; v_refused int := 0;
BEGIN
  INSERT INTO assets (organization_id, name) VALUES (il_v('org'), 'copier') RETURNING id INTO v_asset;
  ASSERT (SELECT ownership FROM assets WHERE id = v_asset) = 'owned', 'T13: ownership does not default to owned';

  INSERT INTO companies (organization_id, name, company_type) VALUES (il_v('org'), 'Lessor', 'vendor') RETURNING id INTO v_co;
  UPDATE assets SET ownership = 'leased', owned_by_company_id = v_co, ownership_ends_on = '2028-06-30'
   WHERE id = v_asset;

  BEGIN UPDATE assets SET ownership = 'borrowed' WHERE id = v_asset;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE assets SET owned_by_company_id = NULL WHERE id = v_asset;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE assets SET ownership = 'owned' WHERE id = v_asset;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  BEGIN UPDATE assets SET ownership = 'owned', owned_by_company_id = NULL WHERE id = v_asset;
  EXCEPTION WHEN check_violation THEN v_refused := v_refused + 1; END;
  ASSERT v_refused = 4, format('T13: %s of 4 bad ownership states refused', v_refused);

  BEGIN
    DELETE FROM companies WHERE id = v_co;
    v_con := NULL;
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS v_con = CONSTRAINT_NAME;
  END;
  ASSERT v_con = 'assets_owned_by_company_id_fkey', format('T13: deleting the owner of a leased asset: %s', v_con);

  INSERT INTO companies (organization_id, name) VALUES (il_v('org'), 'cred holder') RETURNING id INTO v_co;
  INSERT INTO credentials (organization_id, name, company_id) VALUES (il_v('org'), 'held', v_co);
  BEGIN
    DELETE FROM companies WHERE id = v_co;
    v_con := NULL;
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS v_con = CONSTRAINT_NAME;
  END;
  ASSERT v_con = 'credentials_company_id_fkey', format('T13: deleting a company with credentials: %s', v_con);
  ASSERT (SELECT confdeltype FROM pg_constraint WHERE conname = 'credentials_company_id_fkey') = 'r',
    'T13: credentials.company_id is not ON DELETE RESTRICT';
  RAISE NOTICE 'T13 passed (asset ownership checked; companies cannot be deleted from under their records)';
END $$;

ROLLBACK;
