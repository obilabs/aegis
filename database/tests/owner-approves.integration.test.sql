-- Integration test: migration 110 (the owner approves, IT does the work).
--
--   T01  services.request_handling (applications.request_handling until 111;
--        who fulfils since 115): default it_fulfils, CHECK refuses anything
--        else, the pre-115 values included.
--   T02  catalog_item_owner: fits a contact and a catalog item only, one per
--        item, and a hard-deleted catalog item takes its links with it.
--   T03  request_approvals.decided_as takes only the known values (115 added
--        manager / stand_in / it_override to 110's owner / it / admin_override);
--        a request's requester is a contact; purging the contact keeps the
--        request and stamps requester_erased_at (as migration 100 does).
--   T04  Running 110 on sample rows shaped like a 109 database:
--          * users without a contact get one (linked to the one matching
--            contact, or a new one), counted and audited
--          * catalog_items.owner_id becomes catalog_item_owner links, every
--            value accounted for (moved, already linked, or parked)
--          * service_requests.requester_id moves from users to their
--            contacts and the key points at contacts
--        and a second run changes nothing.
--
-- Self-sufficient: creates its own organizations. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE TEMP TABLE oa_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION oa_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM oa_fx WHERE k = p_k $$;

DO $$
DECLARE o uuid; o2 uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('owner approves test') RETURNING id INTO o;
  INSERT INTO organizations (name) VALUES ('owner approves other') RETURNING id INTO o2;
  INSERT INTO oa_fx VALUES ('org', o), ('org2', o2);
END $$;

-- ===========================================================================
-- T01: request_handling (on the service since migration 111)
-- ===========================================================================
DO $$
DECLARE v_svc uuid;
BEGIN
  INSERT INTO services (organization_id, name) VALUES (oa_v('org'), 'T01 service') RETURNING id INTO v_svc;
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
    RAISE EXCEPTION 'T01: a request_handling from before 115 was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE services SET request_handling = NULL WHERE id = v_svc;
    RAISE EXCEPTION 'T01: a null request_handling was accepted';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  -- Gone before T04 runs 110 again (110's type list has no service).
  DELETE FROM services WHERE id = v_svc;
  RAISE NOTICE 'T01 passed (request_handling default and CHECK)';
END $$;

-- ===========================================================================
-- T02: catalog_item_owner
-- ===========================================================================
DO $$
DECLARE v_ci uuid; v_c1 uuid; v_c2 uuid; v_asset uuid; v_refused int := 0;
BEGIN
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (oa_v('org'), 'T02 item', 'service_request') RETURNING id INTO v_ci;
  INSERT INTO contacts (organization_id, first_name) VALUES (oa_v('org'), 'Owner One') RETURNING id INTO v_c1;
  INSERT INTO contacts (organization_id, first_name) VALUES (oa_v('org'), 'Owner Two') RETURNING id INTO v_c2;
  INSERT INTO assets (organization_id, name) VALUES (oa_v('org'), 'T02 asset') RETURNING id INTO v_asset;

  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (oa_v('org'), 'catalog_item', v_ci, 'contact', v_c1, 'catalog_item_owner');

  BEGIN  -- a second owner
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (oa_v('org'), 'catalog_item', v_ci, 'contact', v_c2, 'catalog_item_owner');
  EXCEPTION WHEN unique_violation THEN v_refused := v_refused + 1;
  END;
  BEGIN  -- the role on an asset
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (oa_v('org'), 'asset', v_asset, 'contact', v_c2, 'catalog_item_owner');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1;
  END;
  BEGIN  -- a catalog item of another organization
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
      VALUES (oa_v('org2'), 'catalog_item', v_ci, 'contact', v_c2, 'catalog_item_owner');
  EXCEPTION WHEN integrity_constraint_violation THEN v_refused := v_refused + 1;
  END;
  ASSERT v_refused = 3, format('T02: refused %s of 3 bad links', v_refused);

  DELETE FROM catalog_items WHERE id = v_ci;
  ASSERT NOT EXISTS (SELECT 1 FROM item_links WHERE a_type = 'catalog_item' AND a_id = v_ci),
    'T02: a hard-deleted catalog item kept its links';
  RAISE NOTICE 'T02 passed (catalog_item_owner fits, one per item, forgotten on delete)';
END $$;

-- ===========================================================================
-- T03: decided_as
-- ===========================================================================
DO $$
DECLARE v_c uuid; v_u uuid; v_ci uuid; v_sr uuid;
BEGIN
  INSERT INTO contacts (organization_id, first_name) VALUES (oa_v('org'), 'T03 requester') RETURNING id INTO v_c;
  INSERT INTO users (organization_id, email, contact_id) VALUES (oa_v('org'), 't03@oa.example', v_c) RETURNING id INTO v_u;
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (oa_v('org'), 'T03 item', 'service_request') RETURNING id INTO v_ci;
  -- The requester is a contact now.
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id) VALUES (oa_v('org'), v_c, v_ci) RETURNING id INTO v_sr;
  INSERT INTO request_approvals (request_id, approver_id, decision, decided_as) VALUES (v_sr, v_u, 'approved', 'owner');
  INSERT INTO request_approvals (request_id, approver_id, decision, decided_as) VALUES (v_sr, v_u, 'approved', 'admin_override');
  BEGIN
    INSERT INTO request_approvals (request_id, approver_id, decision, decided_as) VALUES (v_sr, v_u, 'approved', 'boss');
    RAISE EXCEPTION 'T03: an unknown decided_as was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO service_requests (organization_id, requester_id, catalog_item_id) VALUES (oa_v('org'), NULL, v_ci);
    RAISE EXCEPTION 'T03: a request with no requester and no erasure was accepted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- A purge (hard delete of the contact) keeps the request and stamps the erasure.
  UPDATE users SET contact_id = NULL WHERE id = v_u;
  DELETE FROM contacts WHERE id = v_c;
  ASSERT (SELECT requester_id IS NULL AND requester_erased_at IS NOT NULL FROM service_requests WHERE id = v_sr),
    'T03: purging the requester did not erase and stamp the request';
  RAISE NOTICE 'T03 passed (decided_as CHECK; requester is a contact, erased with a stamp on purge)';
END $$;

-- ===========================================================================
-- T04: migration 110 on sample rows shaped like 109.
-- Put catalog_items.owner_id and the old requester key back, then add:
--   users: with a contact; without (new contact); without but one contact has
--          the same email (linked); without and two contacts share the email
--          (new contact); two accounts on one contact; one in another org
--   catalog owners: users id; users id without contact; Better Auth id;
--          unknown id; other org's user; shared contact; already linked to the
--          same contact; already linked to another contact
--   service requests: requester as a users id (what the old key allowed)
-- ===========================================================================
DO $$
DECLARE
  o uuid := oa_v('org'); o2 uuid := oa_v('org2');
  c_ann uuid; c_sh uuid; c_dee uuid; c_eve uuid;
  u_ann uuid; u_bob uuid; u_cat uuid; u_dup uuid; u_sh1 uuid; u_sh2 uuid; u_oth uuid; u_bea uuid; u_dee uuid; u_eve uuid;
  ci uuid;
BEGIN
  ALTER TABLE catalog_items ADD COLUMN owner_id uuid;
  ALTER TABLE service_requests DROP CONSTRAINT service_requests_requester_id_fkey;
  ALTER TABLE service_requests ADD CONSTRAINT service_requests_requester_id_fkey
    FOREIGN KEY (requester_id) REFERENCES users(id) NOT VALID;

  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Ann', 'ann@oa.example') RETURNING id INTO c_ann;
  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Cat', 'CAT@oa.example');
  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Dup1', 'dup@oa.example');
  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Dup2', 'dup@oa.example');
  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Shared', 'sh@oa.example') RETURNING id INTO c_sh;
  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Dee', 'dee@oa.example') RETURNING id INTO c_dee;
  INSERT INTO contacts (organization_id, first_name, email) VALUES (o, 'Eve', 'eve@oa.example') RETURNING id INTO c_eve;

  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'ann@oa.example', c_ann) RETURNING id INTO u_ann;
  INSERT INTO users (organization_id, email, first_name, last_name) VALUES (o, 'bob@oa.example', 'Bob', 'Admin') RETURNING id INTO u_bob;
  INSERT INTO users (organization_id, email) VALUES (o, 'cat@oa.example') RETURNING id INTO u_cat;
  INSERT INTO users (organization_id, email) VALUES (o, 'dup@oa.example') RETURNING id INTO u_dup;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'sh1@oa.example', c_sh) RETURNING id INTO u_sh1;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'sh2@oa.example', c_sh) RETURNING id INTO u_sh2;
  INSERT INTO users (organization_id, email) VALUES (o2, 'oth@oa.example') RETURNING id INTO u_oth;
  INSERT INTO users (organization_id, email, first_name) VALUES (o, 'bea@oa.example', 'Bea') RETURNING id INTO u_bea;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'dee@oa.example', c_dee) RETURNING id INTO u_dee;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'eve@oa.example', c_eve) RETURNING id INTO u_eve;
  INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES ('aaaaaaaa-0000-4000-8000-0000000000be', 'Bea', 'BEA@oa.example', true, now(), now());

  INSERT INTO oa_fx VALUES ('u_bob', u_bob), ('u_cat', u_cat), ('u_dup', u_dup), ('u_oth', u_oth), ('u_bea', u_bea),
                           ('u_ann', u_ann), ('c_ann', c_ann), ('c_dee', c_dee);

  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv users id', 'service_request', u_ann) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_ann', ci);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id) VALUES (o, u_cat, ci);
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id) VALUES (o, u_bob, ci);
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv no contact', 'service_request', u_bob) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_bob', ci);
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id)
    VALUES (o, 'mv better auth', 'service_request', 'aaaaaaaa-0000-4000-8000-0000000000be') RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_bea', ci);
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv unknown', 'service_request', gen_random_uuid()) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_unknown', ci);
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv other org', 'service_request', u_oth) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_oth', ci);
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv shared', 'service_request', u_sh1) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_sh', ci);
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv linked', 'service_request', u_dee) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_dee', ci);
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'catalog_item', ci, 'contact', c_dee, 'catalog_item_owner');
  INSERT INTO catalog_items (organization_id, name, item_type, owner_id) VALUES (o, 'mv other owner', 'service_request', u_eve) RETURNING id INTO ci;
  INSERT INTO oa_fx VALUES ('ci_eve', ci);
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'catalog_item', ci, 'contact', c_ann, 'catalog_item_owner');
  INSERT INTO catalog_items (organization_id, name, item_type) VALUES (o, 'mv no owner', 'service_request');
END $$;

CREATE TEMP TABLE oa_before AS
SELECT (SELECT count(*) FROM item_links) AS links,
       (SELECT count(*) FROM contacts) AS contacts,
       (SELECT count(*) FROM users WHERE contact_id IS NULL) AS users_without_contact,
       (SELECT count(*) FROM service_requests) AS requests,
       (SELECT COALESCE(MAX(chain_seq), 0) FROM audit_log) AS audit_seq;

\set item_links_outer_txn 1
\ir ../migrations/110_owner_approves_requests.sql
\unset item_links_outer_txn

DO $$
DECLARE v_n bigint; v_audit audit_log; v_ok boolean; v_reason text; v_id uuid;
BEGIN
  -- Contacts: 6 users without one (bob, cat, dup, oth, bea, and T03's user
  -- whose contact was purged); cat is linked to the existing CAT@ contact,
  -- the other five get new contacts.
  ASSERT (SELECT users_without_contact FROM oa_before) = 6, 'T04: expected 6 users without a contact';
  ASSERT NOT EXISTS (SELECT 1 FROM users WHERE contact_id IS NULL), 'T04: a user still has no contact';
  SELECT count(*) - (SELECT contacts FROM oa_before) INTO v_n FROM contacts;
  ASSERT v_n = 5, format('T04: expected 5 new contacts, got %s', v_n);
  ASSERT (SELECT c.first_name FROM users u JOIN contacts c ON c.id = u.contact_id WHERE u.id = oa_v('u_cat')) = 'Cat',
    'T04: cat was not linked to the contact with the same email';
  ASSERT (SELECT c.first_name FROM users u JOIN contacts c ON c.id = u.contact_id WHERE u.id = oa_v('u_dup')) IS NULL,
    'T04: dup was linked although two contacts share the email';
  ASSERT (SELECT c.first_name || ' ' || c.last_name FROM users u JOIN contacts c ON c.id = u.contact_id WHERE u.id = oa_v('u_bob')) = 'Bob Admin',
    'T04: bob''s new contact does not carry the user''s name';
  ASSERT (SELECT c.organization_id FROM users u JOIN contacts c ON c.id = u.contact_id WHERE u.id = oa_v('u_oth')) = oa_v('org2'),
    'T04: the other organization''s user got a contact in the wrong organization';

  -- Owners: moved ann, bob, bea; already linked dee; parked unknown, oth, shared, eve.
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'catalog_items' AND column_name = 'owner_id'),
    'T04: catalog_items.owner_id was not dropped';
  SELECT count(*) - (SELECT links FROM oa_before) INTO v_n FROM item_links;
  ASSERT v_n = 3, format('T04: expected 3 new links, got %s', v_n);
  ASSERT EXISTS (SELECT 1 FROM item_links WHERE a_type = 'catalog_item' AND a_id = oa_v('ci_ann')
                    AND b_id = oa_v('c_ann') AND role = 'catalog_item_owner'), 'T04: the users-id owner did not move';
  ASSERT EXISTS (SELECT 1 FROM item_links il JOIN users u ON u.contact_id = il.b_id
                  WHERE il.a_id = oa_v('ci_bob') AND u.id = oa_v('u_bob')), 'T04: the owner without a contact did not move';
  ASSERT EXISTS (SELECT 1 FROM item_links il JOIN users u ON u.contact_id = il.b_id
                  WHERE il.a_id = oa_v('ci_bea') AND u.id = oa_v('u_bea')), 'T04: the Better Auth owner did not move';
  SELECT count(*) INTO v_n FROM item_links WHERE a_type = 'catalog_item' AND a_id = oa_v('ci_dee');
  ASSERT v_n = 1, format('T04: the already-linked owner now has %s links', v_n);
  SELECT count(*) INTO v_n FROM item_links_migration_unplaced WHERE source_table = 'catalog_items.owner_id';
  ASSERT v_n = 4, format('T04: expected 4 parked owners, got %s', v_n);
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced WHERE source_row->>'id' = oa_v('ci_unknown')::text
                    AND reason LIKE '%not a user of this organization%'), 'T04: the unknown owner was not parked';
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced WHERE source_row->>'id' = oa_v('ci_oth')::text
                    AND reason LIKE '%another organization%'), 'T04: the other organization''s owner was not parked';
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced WHERE source_row->>'id' = oa_v('ci_eve')::text
                    AND reason LIKE '%already has another owner%'), 'T04: the conflicting owner was not parked';

  -- Requests: both moved to the users' contacts; key on contacts, RESTRICT.
  ASSERT (SELECT count(*) FROM service_requests sr JOIN contacts c ON c.id = sr.requester_id
           WHERE sr.organization_id = oa_v('org')) = 2,
    'T04: the two sample requests do not point at contacts';
  ASSERT (SELECT count(*) FROM service_requests
           WHERE requester_id IS NULL AND requester_erased_at IS NULL) = 0,
    'T04: a request lost its requester without an erasure';
  ASSERT (SELECT confrelid::regclass::text || ' ' || confdeltype::text || ' ' || convalidated::text FROM pg_constraint
           WHERE conname = 'service_requests_requester_id_fkey') = 'contacts n true',
    'T04: requester_id does not refer to contacts with ON DELETE SET NULL (validated)';

  -- Audit: one per organization for contacts, one for the owner move, no per-link rows.
  SELECT count(*) INTO v_n FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM oa_before) AND action = 'user_contacts_backfilled';
  ASSERT v_n = 2, format('T04: expected 2 contact backfill audit rows, got %s', v_n);
  SELECT * INTO v_audit FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM oa_before) AND action = 'item_links_migrated' AND organization_id = oa_v('org');
  ASSERT (v_audit.new_values->>'moved')::int = 3 AND (v_audit.new_values->>'already_linked')::int = 1
     AND (v_audit.new_values->>'unplaced')::int = 4, format('T04: wrong counts in the audit row: %s', v_audit.new_values);
  SELECT count(*) INTO v_n FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM oa_before) AND action = 'item_link_added';
  ASSERT v_n = 0, format('T04: the move wrote %s per-link audit rows', v_n);
  SELECT ok, first_break_reason INTO v_ok, v_reason FROM verify_audit_log_chain((SELECT audit_seq FROM oa_before) + 1);
  ASSERT v_ok, format('T04: the migration broke the audit chain: %s', v_reason);

  -- The audit trigger is back on.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (oa_v('org'), 'asset', (SELECT id FROM assets WHERE organization_id = oa_v('org') LIMIT 1),
            'contact', oa_v('c_dee'), 'sme') RETURNING id INTO v_id;
  ASSERT EXISTS (SELECT 1 FROM audit_log WHERE entity_id = v_id AND action = 'item_link_added'),
    'T04: the audit trigger was left disabled';
  RAISE NOTICE 'T04 passed (contacts: 1 linked + 5 created; owners: 3 moved, 1 already linked, 4 parked; 2 requests moved)';
END $$;

CREATE TEMP TABLE oa_after AS
SELECT (SELECT count(*) FROM item_links) AS links, (SELECT count(*) FROM contacts) AS contacts;

\set item_links_outer_txn 1
\ir ../migrations/110_owner_approves_requests.sql
\unset item_links_outer_txn

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM item_links) = (SELECT links FROM oa_after)
     AND (SELECT count(*) FROM contacts) = (SELECT contacts FROM oa_after),
    'T04: running 110 again changed something';
  RAISE NOTICE 'T04 replay passed (a second run changes nothing)';
END $$;

ROLLBACK;
