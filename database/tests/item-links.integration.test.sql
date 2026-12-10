-- Integration test: item_links (migrations 107 and 108).
--
-- The ends of a link are polymorphic, so no foreign key protects them; a
-- trigger does. These tests check the trigger really refuses what it should
-- (a link across organizations, across client companies, to an item that does
-- not exist, to a type with no table) and accepts a valid link, that every
-- added or removed link reaches the audit log with its actor, and that
-- hard-deleting an item takes its links with it. T08 runs migration 108 on
-- sample asset_tickets rows and checks every row is accounted for.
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

ROLLBACK;
