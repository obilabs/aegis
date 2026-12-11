-- Integration test: item_links (migrations 107, 108 and 109).
--
-- The ends of a link are polymorphic, so no foreign key protects them; a
-- trigger does. These tests check the trigger really refuses what it should
-- (a link across organizations, across client companies, to an item that does
-- not exist, to a type with no table) and accepts a valid link, that every
-- added or removed link reaches the audit log with its actor, and that
-- hard-deleting an item takes its links with it. T08 runs migration 108 on
-- sample asset_tickets rows and checks every row is accounted for. T09-T13
-- cover migration 109: people roles and the pairs they fit, a vendor's
-- expert on a client's item, one service owner (111), a departed contact's
-- roles staying, applications.owner_id moved with every row accounted for,
-- asset ownership, and credentials.company_id no longer cascading.
--
-- Self-sufficient: creates its own organizations. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE TEMP TABLE il_fx (k text PRIMARY KEY, v uuid);

DO $$
DECLARE
  o uuid; o2 uuid; ca uuid; cb uuid; u uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('item links test') RETURNING id INTO o;
  INSERT INTO organizations (name) VALUES ('item links other org') RETURNING id INTO o2;
  INSERT INTO users (organization_id, email, first_name, last_name)
    VALUES (o, 'links-tech@item-links-test.example', 'Lin', 'Ks') RETURNING id INTO u;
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
  v_start bigint; v_id uuid; v_add audit_log; v_del audit_log; v_ok boolean; v_reason text;
BEGIN
  SELECT COALESCE(MAX(chain_seq), 0) + 1 INTO v_start FROM audit_log;
  PERFORM set_config('aegis.actor_user_id', il_v('user')::text, true);
  PERFORM set_config('aegis.actor_ip', '203.0.113.5', true);

  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_a'), 'audited');
  DELETE FROM item_links WHERE id = v_id;

  SELECT * INTO v_add FROM audit_log WHERE entity_id = v_id AND action = 'item_link_added';
  SELECT * INTO v_del FROM audit_log WHERE entity_id = v_id AND action = 'item_link_removed';
  ASSERT v_add.id IS NOT NULL, 'T05: adding a link wrote no audit row';
  ASSERT v_del.id IS NOT NULL, 'T05: removing a link wrote no audit row';
  ASSERT v_add.user_id = il_v('user') AND v_add.actor_type = 'user', 'T05: the add does not name the actor';
  ASSERT v_add.actor_ip = '203.0.113.5', 'T05: the add lost the actor IP';
  ASSERT v_add.new_values->>'role' = 'audited', 'T05: the add payload lost the link';
  ASSERT v_del.old_values->>'b_id' = il_v('cred_a')::text, 'T05: the remove payload lost the link';
  ASSERT v_add.hash_version = 1 AND v_add.record_hash IS NOT NULL, 'T05: the audit row is not chained';

  SELECT ok, first_break_reason INTO v_ok, v_reason FROM verify_audit_log_chain(v_start);
  ASSERT v_ok, format('T05: link audit rows broke the chain: %s', v_reason);

  -- No actor set: recorded as the system, not dropped.
  PERFORM set_config('aegis.actor_user_id', '', true);
  v_id := il_insert(il_v('org'), 'asset', il_v('asset_own'), 'credential', il_v('cred_a'), 'system-made');
  ASSERT (SELECT actor_type FROM audit_log WHERE entity_id = v_id AND action = 'item_link_added') = 'system',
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
  ASSERT EXISTS (SELECT 1 FROM audit_log WHERE entity_id = v_id AND action = 'item_link_removed'),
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

-- ===========================================================================
-- T08: migration 108 moves asset_tickets into item_links. Recreate the old
--      table with sample rows and run the migration file itself, inside this
--      transaction (item_links_outer_txn skips its BEGIN / COMMIT):
--        * a 'related' row          -> a link without a role
--        * a 'caused_by' row        -> a link with that role
--        * a row already linked     -> skipped (nothing lost)
--        * an already-linked pair with another role -> parked, role kept
--        * an asset in another org  -> parked with the reason
--      and the counts add up, the moved links are audited once per
--      organization (not per link), and the audit trigger is back on.
-- ===========================================================================
DO $$
DECLARE t1 uuid; t2 uuid; t3 uuid; a_other uuid;
BEGIN
  INSERT INTO tickets (organization_id, subject) VALUES (il_v('org'), '108 ticket 1') RETURNING id INTO t1;
  INSERT INTO tickets (organization_id, subject) VALUES (il_v('org'), '108 ticket 2') RETURNING id INTO t2;
  INSERT INTO tickets (organization_id, subject) VALUES (il_v('org'), '108 ticket 3') RETURNING id INTO t3;
  INSERT INTO assets (organization_id, name) VALUES (il_v('org2'), 'other org asset') RETURNING id INTO a_other;
  INSERT INTO il_fx VALUES ('t1', t1), ('t2', t2), ('t3', t3), ('asset_other_org', a_other);

  -- Already linked before 108 (as 107 moved ticket_assets in).
  PERFORM il_insert(il_v('org'), 'ticket', t2, 'asset', il_v('asset_own'));
  PERFORM il_insert(il_v('org'), 'ticket', t3, 'asset', il_v('asset_own'), 'primary');

  -- The old table, as init.sql defines it (FKs left out: the bad row below
  -- is the kind an older install could hold).
  CREATE TABLE public.asset_tickets (
    id uuid DEFAULT gen_random_uuid() NOT NULL PRIMARY KEY,
    asset_id uuid NOT NULL,
    ticket_id uuid NOT NULL,
    relationship_type character varying(50) DEFAULT 'related'::character varying,
    created_at timestamp with time zone DEFAULT now(),
    UNIQUE (asset_id, ticket_id));
  INSERT INTO asset_tickets (asset_id, ticket_id, created_at)
    VALUES (il_v('asset_own'), t1, '2026-01-02T03:04:05Z');            -- moves, no role
  INSERT INTO asset_tickets (asset_id, ticket_id, relationship_type)
    VALUES (il_v('asset_a'), t1, 'caused_by');                         -- moves, role kept
  INSERT INTO asset_tickets (asset_id, ticket_id)
    VALUES (il_v('asset_own'), t2);                                    -- already linked: skipped
  INSERT INTO asset_tickets (asset_id, ticket_id, relationship_type)
    VALUES (il_v('asset_own'), t3, 'affected');                        -- linked as primary: parked
  INSERT INTO asset_tickets (asset_id, ticket_id)
    VALUES (a_other, t1);                                              -- other org: parked
END $$;

CREATE TEMP TABLE il108_before AS
SELECT (SELECT count(*) FROM item_links) AS links,
       (SELECT COALESCE(MAX(chain_seq), 0) FROM audit_log) AS audit_seq;

\set item_links_outer_txn 1
\ir ../migrations/108_item_links_asset_tickets.sql
\unset item_links_outer_txn

DO $$
DECLARE
  v_link item_links; v_n bigint; v_audit audit_log; v_ok boolean; v_reason text; v_id uuid;
BEGIN
  ASSERT to_regclass('public.asset_tickets') IS NULL, 'T08: asset_tickets was not dropped';

  -- Two new links, nothing else.
  SELECT count(*) - (SELECT links FROM il108_before) INTO v_n FROM item_links;
  ASSERT v_n = 2, format('T08: expected 2 new links, got %s', v_n);

  SELECT * INTO v_link FROM item_links
   WHERE a_type = 'asset' AND a_id = il_v('asset_own') AND b_type = 'ticket' AND b_id = il_v('t1');
  ASSERT v_link.id IS NOT NULL, 'T08: the related row did not become a link';
  ASSERT v_link.role IS NULL, format('T08: related should be no role, got %s', v_link.role);
  ASSERT v_link.created_at = '2026-01-02T03:04:05Z', 'T08: created_at was not kept';

  SELECT * INTO v_link FROM item_links
   WHERE a_type = 'asset' AND a_id = il_v('asset_a') AND b_type = 'ticket' AND b_id = il_v('t1');
  ASSERT v_link.role = 'caused_by', 'T08: a non-default relationship_type was not kept as the role';
  ASSERT v_link.company_id = il_v('ca'), 'T08: the moved link did not take the asset''s company';

  -- Duplicate skipped: still exactly one link for that pair.
  SELECT count(*) INTO v_n FROM item_links
   WHERE a_type = 'asset' AND a_id = il_v('asset_own') AND b_type = 'ticket' AND b_id = il_v('t2');
  ASSERT v_n = 1, format('T08: the already-linked pair now has %s links', v_n);
  SELECT count(*) INTO v_n FROM item_links
   WHERE a_type = 'asset' AND a_id = il_v('asset_own') AND b_type = 'ticket' AND b_id = il_v('t3');
  ASSERT v_n = 1, format('T08: the primary pair now has %s links', v_n);

  -- Parked: whole row and reason.
  SELECT count(*) INTO v_n FROM item_links_migration_unplaced WHERE source_table = 'asset_tickets';
  ASSERT v_n = 2, format('T08: expected 2 parked rows, got %s', v_n);
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced
                  WHERE source_table = 'asset_tickets'
                    AND source_row->>'asset_id' = il_v('asset_other_org')::text
                    AND reason LIKE '%organization%'), 'T08: the other-org row was not parked with its reason';
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced
                  WHERE source_table = 'asset_tickets'
                    AND source_row->>'relationship_type' = 'affected'
                    AND reason LIKE '%already linked%'), 'T08: the differing-role row was not parked';

  -- Audited once for the move, not per link; the chain still verifies.
  SELECT count(*) INTO v_n FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM il108_before) AND action = 'item_link_added';
  ASSERT v_n = 0, format('T08: the move wrote %s per-link audit rows', v_n);
  SELECT * INTO v_audit FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM il108_before) AND action = 'item_links_migrated'
     AND organization_id = il_v('org');
  ASSERT v_audit.id IS NOT NULL, 'T08: the move was not audited';
  ASSERT (v_audit.new_values->>'moved')::int = 2
     AND (v_audit.new_values->>'already_linked')::int = 1
     AND (v_audit.new_values->>'unplaced')::int = 2,
    format('T08: wrong counts in the audit row: %s', v_audit.new_values);
  SELECT ok, first_break_reason INTO v_ok, v_reason
    FROM verify_audit_log_chain((SELECT audit_seq FROM il108_before) + 1);
  ASSERT v_ok, format('T08: the move broke the audit chain: %s', v_reason);

  -- The per-link audit trigger is on again.
  v_id := il_insert(il_v('org'), 'ticket', il_v('t2'), 'asset', il_v('asset_a'));
  ASSERT EXISTS (SELECT 1 FROM audit_log WHERE entity_id = v_id AND action = 'item_link_added'),
    'T08: the audit trigger was left disabled';
  RAISE NOTICE 'T08 passed (asset_tickets moved: 2 links, 1 already linked, 2 parked)';
END $$;

-- ===========================================================================
-- T09: people roles fit only their pairs (migration 109); other roles stay
--      free text; `application` is an item type.
-- ===========================================================================
DO $$
DECLARE
  v_svc uuid; v_app uuid; v_loc uuid; v_pat uuid; v_t uuid; v_err text; v_id uuid;
BEGIN
  INSERT INTO services (organization_id, name) VALUES (il_v('org'), '109 service') RETURNING id INTO v_svc;
  INSERT INTO applications (organization_id, name, service_id) VALUES (il_v('org'), '109 app', v_svc) RETURNING id INTO v_app;
  INSERT INTO locations (organization_id, name) VALUES (il_v('org'), '109 site') RETURNING id INTO v_loc;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (il_v('org'), 'Pat', 'Owner') RETURNING id INTO v_pat;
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

  -- Roles outside the list are still free text, as 107 and 108 left them.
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
  INSERT INTO companies (organization_id, name, type) VALUES (il_v('org'), 'Imaging Vendor', 'vendor') RETURNING id INTO v_vendor;
  INSERT INTO contacts (organization_id, first_name, last_name, company_id, contact_type)
    VALUES (il_v('org'), 'Vic', 'Vendor', v_vendor, 'vendor') RETURNING id INTO v_vc;
  INSERT INTO contacts (organization_id, first_name, last_name, company_id, contact_type)
    VALUES (il_v('org'), 'Bea', 'Client-B', il_v('cb'), 'customer') RETURNING id INTO v_bc;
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
-- T11: one service owner per service (migration 111); a departed contact
--      keeps the roles they held (soft delete), a hard delete removes them.
-- ===========================================================================
DO $$
DECLARE
  v_other uuid; v_refused boolean := false; v_n int;
BEGIN
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (il_v('org'), 'Sam', 'Second') RETURNING id INTO v_other;
  BEGIN
    PERFORM il_insert(il_v('org'), 'service', il_v('svc'), 'contact', v_other, 'service_owner');
  EXCEPTION WHEN unique_violation THEN v_refused := true;
  END;
  ASSERT v_refused, 'T11: a service got a second service owner';
  -- The second person can still be its owner or expert.
  PERFORM il_insert(il_v('org'), 'service', il_v('svc'), 'contact', v_other, 'owner');
  PERFORM il_insert(il_v('org'), 'application', il_v('app'), 'contact', v_other, 'sme');

  UPDATE contacts SET is_deleted = true, deleted_at = now() WHERE id = il_v('pat');
  SELECT count(*) INTO v_n FROM item_links
   WHERE ((a_type = 'contact' AND a_id = il_v('pat')) OR (b_type = 'contact' AND b_id = il_v('pat')))
     AND role IN ('owner', 'sme', 'service_owner', 'site_contact');
  ASSERT v_n = 4, format('T11: a departed contact kept %s of 4 roles', v_n);

  DELETE FROM applications WHERE id = il_v('app');
  SELECT count(*) INTO v_n FROM item_links WHERE a_type = 'application' AND a_id = il_v('app');
  ASSERT v_n = 0, 'T11: a hard-deleted application kept its links';
  -- Also clears the service's links before T12 runs 109 again (109's type
  -- list has no service).
  DELETE FROM services WHERE id = il_v('svc');
  SELECT count(*) INTO v_n FROM item_links WHERE b_type = 'service' AND b_id = il_v('svc');
  ASSERT v_n = 0, 'T11: a hard-deleted service kept its links';
  RAISE NOTICE 'T11 passed (one service owner; departed people keep their roles)';
END $$;

-- ===========================================================================
-- T12: migration 109 moves applications.owner_id into application_owner
--      links. Put the column back with sample owners and run the file:
--        * owner with a contact                    -> link
--        * owner without a contact                 -> parked
--        * owner whose contact two accounts share  -> parked
--        * already linked to the owner's contact   -> skipped
--        * already linked to someone else          -> parked
--      and the counts add up, the move is audited once, the column is gone
--      and the audit trigger is back on.
-- ===========================================================================
DO $$
DECLARE
  c1 uuid; c3 uuid; c4 uuid; c5 uuid; u1 uuid; u2 uuid; u3a uuid; u3b uuid; u4 uuid; u5 uuid;
  ap1 uuid; ap2 uuid; ap3 uuid; ap4 uuid; ap5 uuid; ap6 uuid; sv uuid;
BEGIN
  -- Applications belong to a service since migration 111.
  INSERT INTO services (organization_id, name) VALUES (il_v('org'), 'T12 service') RETURNING id INTO sv;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (il_v('org'), 'Ann', 'One') RETURNING id INTO c1;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (il_v('org'), 'Shared', 'Contact') RETURNING id INTO c3;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (il_v('org'), 'Dee', 'Four') RETURNING id INTO c4;
  INSERT INTO contacts (organization_id, first_name, last_name) VALUES (il_v('org'), 'Eve', 'Five') RETURNING id INTO c5;
  INSERT INTO users (organization_id, email, contact_id) VALUES (il_v('org'), 'u1@il109.example', c1) RETURNING id INTO u1;
  INSERT INTO users (organization_id, email) VALUES (il_v('org'), 'u2@il109.example') RETURNING id INTO u2;
  INSERT INTO users (organization_id, email, contact_id) VALUES (il_v('org'), 'u3a@il109.example', c3) RETURNING id INTO u3a;
  INSERT INTO users (organization_id, email, contact_id) VALUES (il_v('org'), 'u3b@il109.example', c3) RETURNING id INTO u3b;
  INSERT INTO users (organization_id, email, contact_id) VALUES (il_v('org'), 'u4@il109.example', c4) RETURNING id INTO u4;
  INSERT INTO users (organization_id, email, contact_id) VALUES (il_v('org'), 'u5@il109.example', c5) RETURNING id INTO u5;

  ALTER TABLE applications ADD COLUMN owner_id uuid REFERENCES users(id) ON DELETE SET NULL;
  INSERT INTO applications (organization_id, service_id, name, owner_id) VALUES (il_v('org'), sv, 'mv owner', u1) RETURNING id INTO ap1;
  INSERT INTO applications (organization_id, service_id, name, owner_id) VALUES (il_v('org'), sv, 'mv no contact', u2) RETURNING id INTO ap2;
  INSERT INTO applications (organization_id, service_id, name, owner_id) VALUES (il_v('org'), sv, 'mv shared', u3a) RETURNING id INTO ap3;
  INSERT INTO applications (organization_id, service_id, name, owner_id) VALUES (il_v('org'), sv, 'mv linked', u4) RETURNING id INTO ap4;
  INSERT INTO applications (organization_id, service_id, name, owner_id) VALUES (il_v('org'), sv, 'mv other owner', u5) RETURNING id INTO ap5;
  INSERT INTO applications (organization_id, service_id, name) VALUES (il_v('org'), sv, 'mv no owner') RETURNING id INTO ap6;
  PERFORM il_insert(il_v('org'), 'application', ap4, 'contact', c4, 'application_owner');
  PERFORM il_insert(il_v('org'), 'application', ap5, 'contact', c1, 'application_owner');

  INSERT INTO il_fx VALUES ('ap1', ap1), ('ap2', ap2), ('ap3', ap3), ('ap4', ap4), ('ap5', ap5), ('c1', c1), ('c4', c4);
END $$;

CREATE TEMP TABLE il109_before AS
SELECT (SELECT count(*) FROM item_links) AS links,
       (SELECT COALESCE(MAX(chain_seq), 0) FROM audit_log) AS audit_seq,
       (SELECT count(*) FROM item_links_migration_unplaced) AS unplaced;

\set item_links_outer_txn 1
\ir ../migrations/109_people_roles_and_asset_ownership.sql
\unset item_links_outer_txn

DO $$
DECLARE
  v_n bigint; v_audit audit_log; v_ok boolean; v_reason text; v_id uuid;
BEGIN
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns
                      WHERE table_schema = 'public' AND table_name = 'applications' AND column_name = 'owner_id'),
    'T12: applications.owner_id was not dropped';

  SELECT count(*) - (SELECT links FROM il109_before) INTO v_n FROM item_links;
  ASSERT v_n = 1, format('T12: expected 1 new link, got %s', v_n);
  ASSERT EXISTS (SELECT 1 FROM item_links
                  WHERE a_type = 'application' AND a_id = il_v('ap1') AND b_type = 'contact'
                    AND b_id = il_v('c1') AND role = 'application_owner'), 'T12: the owner did not become a link';
  SELECT count(*) INTO v_n FROM item_links WHERE a_type = 'application' AND a_id = il_v('ap4');
  ASSERT v_n = 1, format('T12: the already-linked owner now has %s links', v_n);

  SELECT count(*) - (SELECT unplaced FROM il109_before) INTO v_n FROM item_links_migration_unplaced;
  ASSERT v_n = 3, format('T12: expected 3 parked owners, got %s', v_n);
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced
                  WHERE source_table = 'applications.owner_id' AND source_row->>'id' = il_v('ap2')::text
                    AND reason LIKE '%no contact record%'), 'T12: the owner without a contact was not parked';
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced
                  WHERE source_table = 'applications.owner_id' AND source_row->>'id' = il_v('ap3')::text
                    AND reason LIKE '%shared by 2 user accounts%'), 'T12: the shared contact was not parked';
  ASSERT EXISTS (SELECT 1 FROM item_links_migration_unplaced
                  WHERE source_table = 'applications.owner_id' AND source_row->>'id' = il_v('ap5')::text
                    AND reason LIKE '%already has another owner%'), 'T12: the conflicting owner was not parked';

  SELECT count(*) INTO v_n FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM il109_before) AND action = 'item_link_added';
  ASSERT v_n = 0, format('T12: the move wrote %s per-link audit rows', v_n);
  SELECT * INTO v_audit FROM audit_log
   WHERE chain_seq > (SELECT audit_seq FROM il109_before) AND action = 'item_links_migrated'
     AND organization_id = il_v('org');
  ASSERT v_audit.id IS NOT NULL, 'T12: the move was not audited';
  ASSERT (v_audit.new_values->>'moved')::int = 1
     AND (v_audit.new_values->>'already_linked')::int = 1
     AND (v_audit.new_values->>'unplaced')::int = 3,
    format('T12: wrong counts in the audit row: %s', v_audit.new_values);
  SELECT ok, first_break_reason INTO v_ok, v_reason
    FROM verify_audit_log_chain((SELECT audit_seq FROM il109_before) + 1);
  ASSERT v_ok, format('T12: the move broke the audit chain: %s', v_reason);

  v_id := il_insert(il_v('org'), 'application', il_v('ap2'), 'contact', il_v('c4'), 'sme');
  ASSERT EXISTS (SELECT 1 FROM audit_log WHERE entity_id = v_id AND action = 'item_link_added'),
    'T12: the audit trigger was left disabled';
  RAISE NOTICE 'T12 passed (applications.owner_id moved: 1 link, 1 already linked, 3 parked)';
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

  INSERT INTO companies (organization_id, name, type) VALUES (il_v('org'), 'Lessor', 'vendor') RETURNING id INTO v_co;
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
