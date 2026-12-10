-- Integration test: item_links (migration 107).
--
-- The ends of a link are polymorphic, so no foreign key protects them; a
-- trigger does. These tests check the trigger really refuses what it should
-- (a link across organizations, across client companies, to an item that does
-- not exist, to a type with no table) and accepts a valid link, that every
-- added or removed link reaches the audit log with its actor, and that
-- hard-deleting an item takes its links with it.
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
                      'project_documents', 'asset_credentials', 'asset_documents']) t
   WHERE to_regclass('public.' || t) IS NOT NULL;
  ASSERT v_left IS NULL, format('T07: old link tables still exist: %s', v_left);
  RAISE NOTICE 'T07 passed (old link tables dropped)';
END $$;

ROLLBACK;
