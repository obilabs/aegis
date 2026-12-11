-- Integration test: a manual contact purge is recorded, or it does not happen.
--
-- Run via: apps/aegis/scripts/test-db.sh contact-purge-audit
--
-- Covers the two manually triggered purge routes:
--   * app/api/portal/admin/contacts/[id]/purge/route.ts
--   * app/api/portal/admin/contacts/bulk/purge/route.ts
--
-- Same bug class as `lib/retention-purge.ts` (fixed in #55), reached by a human
-- clicking a button rather than by a 2am job. Both routes called
-- fire-and-forget `logAudit` — un-awaited, on the module pool, so always in a
-- transaction of its own, and swallowing its own failure into a console line —
-- and then hard-deleted the contact in a separate transaction. Two failures,
-- one in each direction, both reproduced below:
--
--   * T03: the audit write fails; the old code destroyed the contacts anyway
--     and answered 204 / `{purged: n}`.
--   * T04: the DELETE fails; the old code had already committed a
--     `contact_purged` row describing a purge that never happened. The failure
--     is induced the same way as T03's, because the schema reason it used to
--     happen by itself was itself a bug and is fixed — see T04 and T09.
--
-- T03 is the load-bearing one and it is not mocked: a trigger RAISEs on the
-- real INSERT, which is what a NOT NULL violation, a broken hash chain or a
-- revoked privilege all look like from the caller.
--
-- Self-sufficient: creates its own organisation, and scopes chain verification
-- to the rows it wrote (p_from_seq) so it passes on a dev database that already
-- holds unchained legacy history. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

-- ===========================================================================
-- T00: the classification, once.
--
-- This is the same data as `CONTACT_LINK_COLUMNS` in `lib/contact-purge.ts`,
-- and `lib/contact-purge.test.ts` parses THESE rows and asserts the TypeScript
-- matches them — so there is one list, checked from both sides, rather than a
-- copy per language that drifts quietly.
--
--   delete — the row is meaningless without the contact; the purge removes it
--   detach — the row outlives the person; ON DELETE SET NULL nulls the link
--
-- There is no third disposition. The five `blocks` rows this list used to carry
-- (access_requests, asset_requests, offboarding_requests) were NOT NULL against
-- an ON DELETE SET NULL foreign key, so Postgres refused the parent delete and
-- the contact could not be purged at all. Migration 100 made them nullable with
-- an `*_erased_at` stamp, which turns them into ordinary `detach` columns; T09
-- pins that, and T08 now checks the schema for the SHAPE of that bug instead of
-- keeping a list of its instances.
--
-- T08 compares this against pg_constraint, so a new column referencing
-- `contacts` fails here until somebody classifies it.
-- ===========================================================================
CREATE TEMP TABLE cp_classification (table_name text, column_name text, disposition text);
INSERT INTO cp_classification (table_name, column_name, disposition) VALUES
  ('contact_tags',           'contact_id',        'delete'),
  ('contact_group_members',  'contact_id',        'delete'),
  ('dynamic_group_members',  'contact_id',        'delete'),
  ('contact_files',          'contact_id',        'delete'),
  ('email_preferences',      'contact_id',        'delete'),
  ('kb_contributors',        'contact_id',        'delete'),
  ('kb_permissions',         'contact_id',        'delete'),
  ('team_members',           'contact_id',        'delete'),
  ('workspace_members',      'contact_id',        'delete'),
  ('tickets',                'contact_id',        'detach'),
  ('assets',                 'contact_id',        'detach'),
  ('projects',               'contact_id',        'detach'),
  ('ai_chat_sessions',       'contact_id',        'detach'),
  ('onboarding_requests',    'contact_id',        'detach'),
  ('departments',            'head_contact_id',   'detach'),
  ('contacts',               'reports_to_id',     'detach'),
  ('users',                  'contact_id',        'detach'),
  ('access_requests',        'requester_id',      'detach'),
  ('access_requests',        'for_contact_id',    'detach'),
  ('asset_requests',         'requester_id',      'detach'),
  ('asset_requests',         'for_contact_id',    'detach'),
  ('offboarding_requests',   'contact_id',        'detach'),
  ('service_requests',       'requester_id',      'detach');

-- The `detach` columns that carry an erasure stamp, and the stamp's name. Same
-- data as `erasedAtColumn` in lib/contact-purge.ts, which the TypeScript test
-- checks against these rows.
CREATE TEMP TABLE cp_erasure_stamps (table_name text, column_name text, stamp_column text);
INSERT INTO cp_erasure_stamps (table_name, column_name, stamp_column) VALUES
  ('access_requests',      'requester_id',   'requester_erased_at'),
  ('access_requests',      'for_contact_id', 'for_contact_erased_at'),
  ('asset_requests',       'requester_id',   'requester_erased_at'),
  ('asset_requests',       'for_contact_id', 'for_contact_erased_at'),
  ('offboarding_requests', 'contact_id',     'contact_erased_at'),
  ('service_requests',     'requester_id',   'requester_erased_at');

-- ===========================================================================
-- T01: single-contact purge, happy path. The transaction deletes the contact
--      and appends ONE audit row describing it, and the chain still verifies.
--
--      The statements are the ones the route issues, in order, on one
--      connection inside one transaction: junction cleanup, contact DELETE,
--      audit INSERT.
-- ===========================================================================
DO $$
DECLARE
  v_org_id    uuid;
  v_actor     uuid;
  v_contact   uuid;
  v_tag_id    uuid;
  v_start_seq bigint;
  v_junction  int;
  v_deleted   int;
  v_audit_id  uuid;
  v_audit     audit_log;
  v_count     int;
  v_ok        boolean;
  v_reason    text;
BEGIN
  INSERT INTO organizations (name) VALUES ('contact purge audit test org')
    RETURNING id INTO v_org_id;

  INSERT INTO users (organization_id, email, first_name, last_name)
    VALUES (v_org_id, 'admin@purge-test.example', 'Pat', 'Admin')
    RETURNING id INTO v_actor;

  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, email, is_deleted, deleted_at)
    VALUES (v_org_id, 'employee', 'Ada', 'Lovelace', 'ada@purge-test.example', true, NOW() - interval '1 day')
    RETURNING id INTO v_contact;

  INSERT INTO tags (organization_id, name) VALUES (v_org_id, 'cp-test-tag')
    RETURNING id INTO v_tag_id;
  INSERT INTO contact_tags (contact_id, tag_id) VALUES (v_contact, v_tag_id);

  v_start_seq := COALESCE((SELECT MAX(chain_seq) FROM audit_log), 0) + 1;

  -- --- the purge transaction -------------------------------------------------
  DELETE FROM contact_tags WHERE contact_id = v_contact;
  GET DIAGNOSTICS v_junction = ROW_COUNT;

  DELETE FROM contacts WHERE id = v_contact;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  INSERT INTO audit_log (
    organization_id, actor_type, user_id, actor_name, actor_email, actor_ip,
    action, action_category, entity_type, entity_id, entity_name,
    old_values, new_values, changed_fields, success, error_message
  ) VALUES (
    v_org_id, 'user', v_actor, 'Admin', 'admin@purge-test.example', '203.0.113.7',
    'contact_purged', 'delete', 'contacts', v_contact, 'Ada Lovelace',
    NULL,
    jsonb_build_object(
      'email',         'ada@purge-test.example',
      'first_name',    'Ada',
      'last_name',     'Lovelace',
      'contact_type',  'employee',
      'junction_rows', v_junction
    ),
    NULL, true, NULL
  ) RETURNING id INTO v_audit_id;
  -- --- end of the purge transaction ------------------------------------------

  ASSERT v_deleted = 1, format('T01: expected 1 contact deleted, got %s', v_deleted);
  ASSERT v_junction = 1, format('T01: expected 1 junction row cleaned, got %s', v_junction);

  SELECT * INTO v_audit FROM audit_log WHERE id = v_audit_id;

  -- A human asked for this one, unlike the retention purge: actor_type 'user',
  -- and the actor is identified.
  ASSERT v_audit.actor_type = 'user',
    format('T01: actor_type should be user, got %s', v_audit.actor_type);
  ASSERT v_audit.user_id = v_actor, 'T01: audit row does not name the admin who asked';
  ASSERT v_audit.actor_ip = '203.0.113.7', 'T01: audit row lost the actor IP';
  ASSERT v_audit.action = 'contact_purged', 'T01: wrong action';
  ASSERT v_audit.action_category = 'delete', 'T01: wrong action_category';
  ASSERT v_audit.entity_type = 'contacts', 'T01: wrong entity_type';
  ASSERT v_audit.entity_id = v_contact, 'T01: audit row does not name the purged contact';
  ASSERT v_audit.success IS TRUE, 'T01: success should be true';

  -- The payload is in new_values, the column the rest of the codebase uses.
  ASSERT v_audit.new_values IS NOT NULL, 'T01: new_values is empty — the payload went nowhere';
  ASSERT v_audit.new_values->>'email' = 'ada@purge-test.example',
    'T01: payload lost the contact email';
  ASSERT (v_audit.new_values->>'junction_rows')::int = 1, 'T01: payload lost junction_rows';

  -- The row is chained, not legacy, and the caller set none of the framing.
  ASSERT v_audit.hash_version = 1,
    format('T01: audit row is not chained (hash_version %s)', v_audit.hash_version);
  ASSERT v_audit.record_hash IS NOT NULL, 'T01: audit row has no record_hash';
  ASSERT v_audit.chain_seq IS NOT NULL, 'T01: audit row has no chain_seq';

  SELECT ok, first_break_reason INTO v_ok, v_reason
    FROM verify_audit_log_chain(v_start_seq);
  ASSERT v_ok, format('T01: the purge broke the audit chain: %s', v_reason);

  SELECT COUNT(*) INTO v_count
    FROM audit_log
   WHERE organization_id = v_org_id AND action = 'contact_purged';
  ASSERT v_count = 1, format('T01: expected exactly 1 audit row, got %s', v_count);

  RAISE NOTICE 'T01 passed (single purge recorded: user actor, new_values payload, chain intact)';
END $$;

-- ===========================================================================
-- T02: bulk purge, happy path. One audit row PER contact (so the trail stays
--      queryable by entity_id), all inside the one transaction, chain intact.
-- ===========================================================================
DO $$
DECLARE
  v_org_id    uuid;
  v_actor     uuid;
  v_ids       uuid[];
  v_c         record;
  v_start_seq bigint;
  v_deleted   int;
  v_count     int;
  v_ok        boolean;
  v_reason    text;
BEGIN
  SELECT id INTO v_org_id FROM organizations
   WHERE name = 'contact purge audit test org' LIMIT 1;
  SELECT id INTO v_actor FROM users WHERE organization_id = v_org_id LIMIT 1;

  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, email, is_deleted, deleted_at)
  SELECT v_org_id, 'employee', 'Bulk', 'Number ' || g, 'bulk' || g || '@purge-test.example', true, NOW() - interval '2 days'
    FROM generate_series(1, 3) g;

  SELECT array_agg(id) INTO v_ids FROM contacts
   WHERE organization_id = v_org_id AND first_name = 'Bulk';

  v_start_seq := COALESCE((SELECT MAX(chain_seq) FROM audit_log), 0) + 1;

  -- --- the purge transaction -------------------------------------------------
  CREATE TEMP TABLE cp_batch ON COMMIT DROP AS
    SELECT id, first_name, last_name, email, contact_type
      FROM contacts WHERE id = ANY(v_ids);

  DELETE FROM contact_tags WHERE contact_id = ANY(v_ids);
  DELETE FROM contacts WHERE id = ANY(v_ids);
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  FOR v_c IN SELECT * FROM cp_batch LOOP
    INSERT INTO audit_log (
      organization_id, actor_type, user_id, actor_name, actor_email, actor_ip,
      action, action_category, entity_type, entity_id, entity_name,
      old_values, new_values, changed_fields, success, error_message
    ) VALUES (
      v_org_id, 'user', v_actor, 'Admin', 'admin@purge-test.example', '203.0.113.7',
      'contact_purged', 'delete', 'contacts', v_c.id, v_c.first_name || ' ' || v_c.last_name,
      NULL,
      jsonb_build_object(
        'email',         v_c.email,
        'contact_type',  v_c.contact_type,
        'batch_size',    array_length(v_ids, 1),
        'batch_deleted', v_deleted
      ),
      NULL, true, NULL
    );
  END LOOP;
  -- --- end of the purge transaction ------------------------------------------

  ASSERT v_deleted = 3, format('T02: expected 3 contacts deleted, got %s', v_deleted);

  SELECT COUNT(*) INTO v_count FROM contacts WHERE id = ANY(v_ids);
  ASSERT v_count = 0, format('T02: %s contacts survived the bulk purge', v_count);

  -- One row per contact, each naming its own contact.
  SELECT COUNT(*) INTO v_count
    FROM audit_log WHERE action = 'contact_purged' AND entity_id = ANY(v_ids);
  ASSERT v_count = 3, format('T02: expected 3 audit rows (one per contact), got %s', v_count);

  SELECT COUNT(DISTINCT entity_id) INTO v_count
    FROM audit_log WHERE action = 'contact_purged' AND entity_id = ANY(v_ids);
  ASSERT v_count = 3, 'T02: the bulk rows do not name three distinct contacts';

  -- Every row in the batch chained, in one transaction, without forking.
  SELECT ok, first_break_reason INTO v_ok, v_reason
    FROM verify_audit_log_chain(v_start_seq);
  ASSERT v_ok, format('T02: the bulk purge broke the audit chain: %s', v_reason);

  DROP TABLE cp_batch;

  RAISE NOTICE 'T02 passed (bulk purge recorded: one chained row per contact)';
END $$;

-- ===========================================================================
-- T03: THE IMPORTANT ONE. Make the audit write really fail, and check the
--      contacts survive.
--
--      The failure is induced with a trigger that RAISEs on the actual INSERT
--      — the same thing the caller sees from a NOT NULL violation, a chain
--      error or a revoked privilege. No mock, no stubbed return value.
--
--      The purge statements run inside a plpgsql BEGIN/EXCEPTION block, which
--      is a savepoint — the same rollback boundary the route's BEGIN/ROLLBACK
--      gives it. So "did the DELETE survive the failed audit write" is a real
--      question here, and the answer must be no.
--
--      Before the fix this was the route's behaviour on this exact input:
--      contacts gone, zero audit rows, HTTP 204 (or `{purged: 2}`).
-- ===========================================================================
DO $$
DECLARE
  v_org_id uuid;
  v_c1     uuid;
  v_c2     uuid;
  v_ids    uuid[];
  v_caught text;
  v_count  int;
  v_audits int;
BEGIN
  INSERT INTO organizations (name) VALUES ('contact purge abort test org')
    RETURNING id INTO v_org_id;

  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, is_deleted, deleted_at)
    VALUES (v_org_id, 'employee', 'Must', 'Survive', true, NOW() - interval '1 day')
    RETURNING id INTO v_c1;
  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, is_deleted, deleted_at)
    VALUES (v_org_id, 'employee', 'Also', 'Survive', true, NOW() - interval '1 day')
    RETURNING id INTO v_c2;

  v_ids := ARRAY[v_c1, v_c2];

  -- Break the audit write for contact purges only.
  EXECUTE $f$
    CREATE OR REPLACE FUNCTION cp_test_break_audit() RETURNS trigger
    LANGUAGE plpgsql AS $body$
    BEGIN
      IF NEW.action = 'contact_purged' THEN
        RAISE EXCEPTION 'simulated audit write failure'
          USING ERRCODE = 'io_error';
      END IF;
      RETURN NEW;
    END $body$;
  $f$;
  EXECUTE 'CREATE TRIGGER trg_zz_cp_test_break_audit BEFORE INSERT ON audit_log '
          'FOR EACH ROW EXECUTE FUNCTION cp_test_break_audit()';

  v_caught := 'no error';
  BEGIN
    DELETE FROM contact_tags WHERE contact_id = ANY(v_ids);
    DELETE FROM contacts WHERE id = ANY(v_ids);

    INSERT INTO audit_log (
      organization_id, actor_type, action, action_category,
      entity_type, entity_id, new_values, success
    ) VALUES (
      v_org_id, 'user', 'contact_purged', 'delete', 'contacts', v_c1,
      jsonb_build_object('email', 'must-survive@purge-test.example'), true
    );

    v_caught := 'PURGE COMMITTED WITHOUT ITS AUDIT ROW (BAD)';
  EXCEPTION WHEN others THEN
    -- The route's `catch { ROLLBACK; throw }`: the savepoint unwinds and the
    -- error is kept, not swallowed. The caller gets a 500 saying nothing was
    -- deleted — never a 204.
    v_caught := SQLERRM;
  END;

  EXECUTE 'DROP TRIGGER trg_zz_cp_test_break_audit ON audit_log';
  EXECUTE 'DROP FUNCTION cp_test_break_audit()';

  ASSERT v_caught = 'simulated audit write failure',
    format('T03: the failed audit write did not abort the purge. got: %s', v_caught);

  -- The point of the whole exercise.
  SELECT COUNT(*) INTO v_count FROM contacts WHERE id = ANY(v_ids);
  ASSERT v_count = 2,
    format('T03: %s of 2 contacts were destroyed by a purge that could not be recorded', 2 - v_count);

  -- And nothing was half-recorded either.
  SELECT COUNT(*) INTO v_audits FROM audit_log WHERE organization_id = v_org_id;
  ASSERT v_audits = 0,
    format('T03: expected no audit rows for the aborted purge, got %s', v_audits);

  RAISE NOTICE 'T03 passed (a contact purge whose audit write fails deletes nothing)';
END $$;

-- ===========================================================================
-- T04: the other direction — a DELETE that fails must leave no audit row
--      claiming it succeeded.
--
--      This used to need no simulation: `access_requests.requester_id` /
--      `for_contact_id` were NOT NULL with an ON DELETE SET NULL foreign key,
--      so deleting a contact named on an access request was refused outright
--      and that was the fixture. That refusal was a bug — it made anyone named
--      on a request permanently undeletable — and migration 100 fixed it, so
--      the fixture is gone and T09 now pins the fix.
--
--      The property is still worth pinning, because the next constraint that
--      refuses a contact delete (a RESTRICT foreign key, a validation trigger,
--      a check added in five years' time) must not produce a committed
--      `contact_purged` row either. So the refusal is induced the way T03
--      induces its failure: a trigger that raises on the real DELETE.
--
--      Before the fix in #57 this input gave: one committed audit row (written
--      on another connection, before the DELETE ran), nothing deleted, 500.
DO $$
DECLARE
  v_org_id uuid;
  v_c      uuid;
  v_caught text;
  v_count  int;
  v_audits int;
BEGIN
  INSERT INTO organizations (name) VALUES ('contact purge rollback test org')
    RETURNING id INTO v_org_id;

  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, is_deleted, deleted_at)
    VALUES (v_org_id, 'employee', 'Blocked', 'ByConstraint', true, NOW() - interval '1 day')
    RETURNING id INTO v_c;

  -- Stand in for any constraint that refuses the delete.
  EXECUTE $f$
    CREATE OR REPLACE FUNCTION cp_test_refuse_delete() RETURNS trigger
    LANGUAGE plpgsql AS $body$
    BEGIN
      RAISE EXCEPTION 'simulated constraint refusing the contact delete'
        USING ERRCODE = 'foreign_key_violation';
    END $body$;
  $f$;
  EXECUTE 'CREATE TRIGGER trg_zz_cp_test_refuse_delete BEFORE DELETE ON contacts '
          'FOR EACH ROW EXECUTE FUNCTION cp_test_refuse_delete()';

  v_caught := 'no error';
  BEGIN
    DELETE FROM contact_tags WHERE contact_id = v_c;
    DELETE FROM contacts WHERE id = v_c;

    INSERT INTO audit_log (
      organization_id, actor_type, action, action_category,
      entity_type, entity_id, new_values, success
    ) VALUES (
      v_org_id, 'user', 'contact_purged', 'delete', 'contacts', v_c,
      jsonb_build_object('email', 'blocked@purge-test.example'), true
    );

    v_caught := 'DELETE SUCCEEDED (the trigger did not fire — revisit this test)';
  EXCEPTION WHEN foreign_key_violation THEN
    -- The route's `catch { ROLLBACK; throw }`: nothing deleted, nothing
    -- recorded, 500.
    v_caught := 'refused';
  END;

  EXECUTE 'DROP TRIGGER trg_zz_cp_test_refuse_delete ON contacts';
  EXECUTE 'DROP FUNCTION cp_test_refuse_delete()';

  ASSERT v_caught = 'refused',
    format('T04: expected the delete to be refused, got: %s', v_caught);

  SELECT COUNT(*) INTO v_count FROM contacts WHERE id = v_c;
  ASSERT v_count = 1, 'T04: the contact went after all';

  -- The row must not exist: nothing was purged.
  SELECT COUNT(*) INTO v_audits
    FROM audit_log WHERE organization_id = v_org_id AND action = 'contact_purged';
  ASSERT v_audits = 0,
    format('T04: %s audit row(s) claim a purge that the database refused', v_audits);

  -- Negative control: the SAME fixture, with nothing refusing, purges and
  -- records. Without this, a T04 that passed because the fixture never
  -- deletes anything would look identical to a T04 that passed because the
  -- rollback works.
  DELETE FROM contacts WHERE id = v_c;
  INSERT INTO audit_log (
    organization_id, actor_type, action, action_category,
    entity_type, entity_id, new_values, success
  ) VALUES (
    v_org_id, 'user', 'contact_purged', 'delete', 'contacts', v_c,
    jsonb_build_object('email', 'blocked@purge-test.example'), true
  );

  SELECT COUNT(*) INTO v_count FROM contacts WHERE id = v_c;
  ASSERT v_count = 0, 'T04: the control delete did not work, so the test proves nothing';
  SELECT COUNT(*) INTO v_audits
    FROM audit_log WHERE organization_id = v_org_id AND action = 'contact_purged';
  ASSERT v_audits = 1, format('T04: the control purge recorded %s rows', v_audits);

  RAISE NOTICE 'T04 passed (a refused delete leaves no audit row claiming otherwise)';
END $$;

-- ===========================================================================
-- T05: regression guard on the chain framing. The routes must not set
--      chain_seq / hash_version / previous_hash / record_hash themselves —
--      migration 099's trigger owns them. A caller-supplied record_hash is
--      overwritten, so a route that "helpfully" computes one is not quietly
--      trusted.
-- ===========================================================================
DO $$
DECLARE
  v_org_id uuid;
  v_id     uuid;
  v_row    audit_log;
BEGIN
  SELECT id INTO v_org_id FROM organizations
   WHERE name = 'contact purge audit test org' LIMIT 1;

  INSERT INTO audit_log (
    organization_id, actor_type, action, action_category, entity_type,
    new_values, success, chain_seq, hash_version, previous_hash, record_hash
  ) VALUES (
    v_org_id, 'user', 'contact_purged', 'delete', 'contacts',
    '{"email":"forged@purge-test.example"}'::jsonb, true,
    -999, 7, repeat('0', 64), repeat('f', 64)
  ) RETURNING id INTO v_id;

  SELECT * INTO v_row FROM audit_log WHERE id = v_id;

  ASSERT v_row.chain_seq <> -999, 'T05: the caller set chain_seq and the database kept it';
  ASSERT v_row.hash_version = 1, format('T05: hash_version should be 1, got %s', v_row.hash_version);
  ASSERT v_row.record_hash <> repeat('f', 64), 'T05: the caller forged record_hash and it stuck';

  RAISE NOTICE 'T05 passed (the chain framing is the database''s, not the caller''s)';
END $$;

-- ===========================================================================
-- T06 / T07: nothing left behind, on BOTH paths.
--
-- The reason lib/contact-purge.ts exists is that "purge a contact" was a
-- hand-written list of table names copied into three files. A test that
-- exercises one path proves nothing about the others, so the fixture below is
-- run through the single-contact path (T06) and the bulk path (T07), and both
-- assert the same two things:
--
--   * every `delete` table holds NO row for the purged contact — memberships,
--     tags, credential links, file links and preferences mean nothing without
--     the person and are exactly the residue an erasure request is meant to
--     remove. Left behind they are silent: ON DELETE SET NULL nulls the link
--     wherever it can, so there is no error and no count;
--   * every `detach` table KEPT its row, with a null link — a ticket, an asset
--     and a reporting line are records of things that happened and outlive the
--     person. A purge that deleted those would be destroying history, which is
--     the opposite failure.
--
-- The fixture includes the three request tables (`access_requests`,
-- `asset_requests`, `offboarding_requests`), which is the whole point of
-- migration 100: a contact named on one of those could not be purged by EITHER
-- path before it — Postgres refused the delete and the admin got a 500 — so
-- these two tests ran on a fixture that quietly excluded the hardest case. They
-- now carry it, and the assertions below check both that the purge goes through
-- and that each surviving row is stamped with when its link was erased.
--
-- The delete list is read from cp_classification, so the test cannot drift
-- from the code's definition of a purge.
-- ===========================================================================

-- One contact wired into every `delete` table, plus four `detach` tables.
CREATE FUNCTION cp_make_linked_contact(p_org uuid, p_label text)
RETURNS uuid LANGUAGE plpgsql AS $fn$
DECLARE
  v_c uuid; v_tag uuid; v_cg uuid; v_dg uuid; v_cred uuid; v_asset uuid;
  v_svc uuid; v_lic uuid; v_ws uuid; v_team uuid; v_user uuid; v_tier uuid;
BEGIN
  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, is_deleted, deleted_at)
    VALUES (p_org, 'employee', p_label, 'Linked', true, NOW() - interval '1 day')
    RETURNING id INTO v_c;

  INSERT INTO tags (organization_id, name) VALUES (p_org, p_label || '-tag') RETURNING id INTO v_tag;
  INSERT INTO contact_groups (organization_id, name) VALUES (p_org, p_label || '-cg') RETURNING id INTO v_cg;
  INSERT INTO dynamic_groups (organization_id, name) VALUES (p_org, p_label || '-dg') RETURNING id INTO v_dg;
  INSERT INTO credentials (organization_id, name) VALUES (p_org, p_label || '-cred') RETURNING id INTO v_cred;
  INSERT INTO assets (organization_id, name, contact_id) VALUES (p_org, p_label || '-asset', v_c) RETURNING id INTO v_asset;
  INSERT INTO services (organization_id, name) VALUES (p_org, p_label || '-svc') RETURNING id INTO v_svc;
  INSERT INTO service_licenses (organization_id, service_id, name) VALUES (p_org, v_svc, 'Standard') RETURNING id INTO v_lic;
  INSERT INTO workspaces (organization_id, name, code) VALUES (p_org, p_label || '-ws', p_label) RETURNING id INTO v_ws;
  INSERT INTO teams (organization_id, workspace_id, name) VALUES (p_org, v_ws, p_label || '-team') RETURNING id INTO v_team;

  -- every `delete` table
  INSERT INTO contact_tags (contact_id, tag_id) VALUES (v_c, v_tag);
  INSERT INTO contact_group_members (group_id, contact_id) VALUES (v_cg, v_c);
  INSERT INTO dynamic_group_members (group_id, contact_id) VALUES (v_dg, v_c);
  INSERT INTO contact_files (contact_id, file_id, file_name, file_path)
    VALUES (v_c, gen_random_uuid(), p_label || '.pdf', '/' || p_label || '.pdf');
  INSERT INTO email_preferences (contact_id) VALUES (v_c);
  -- links to other items (item_links, migration 107): not foreign keys, so
  -- not in the classification; the purge removes them explicitly
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id) VALUES (p_org, 'contact', v_c, 'credential', v_cred);
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id) VALUES (p_org, 'asset', v_asset, 'contact', v_c);
  -- service ownership and a license seat are people-role links (migration 111)
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (p_org, 'contact', v_c, 'service', v_svc, 'service_owner');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (p_org, 'contact', v_c, 'license', v_lic, 'license_holder');
  INSERT INTO kb_contributors (organization_id, contact_id) VALUES (p_org, v_c);
  INSERT INTO kb_permissions (organization_id, permission, contact_id) VALUES (p_org, 'read', v_c);
  INSERT INTO team_members (team_id, contact_id) VALUES (v_team, v_c);
  INSERT INTO workspace_members (workspace_id, contact_id) VALUES (v_ws, v_c);

  -- `detach` tables: these rows must SURVIVE with a null link
  INSERT INTO tickets (organization_id, subject, contact_id)
    VALUES (p_org, p_label || ' ticket', v_c);
  INSERT INTO projects (organization_id, name, contact_id)
    VALUES (p_org, p_label || ' project', v_c);
  -- The reportee was given this manager before the manager left: a deleted
  -- contact cannot become someone's manager (trigger, migration 115).
  UPDATE contacts SET is_deleted = false WHERE id = v_c;
  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, reports_to_id)
    VALUES (p_org, 'employee', p_label, 'Reportee', v_c);
  UPDATE contacts SET is_deleted = true WHERE id = v_c;

  -- The three request tables: `detach` since migration 100, and the reason it
  -- exists. Both contact columns point at the same person, so the purge has to
  -- null two NOT-NULL-until-100 columns on one row.
  SELECT id INTO v_user FROM users WHERE organization_id = p_org LIMIT 1;
  IF v_user IS NULL THEN
    INSERT INTO users (organization_id, email, first_name, last_name)
      VALUES (p_org, p_label || '-admin@purge-test.example', 'Pat', 'Admin')
      RETURNING id INTO v_user;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM catalog_items WHERE organization_id = p_org) THEN
    INSERT INTO catalog_items (organization_id, name, item_type) VALUES (p_org, p_label || '-item', 'service_request');
  END IF;

  INSERT INTO asset_request_tiers (organization_id, name, category)
    VALUES (p_org, p_label || '-tier', 'laptop') RETURNING id INTO v_tier;

  INSERT INTO access_requests (organization_id, requester_id, for_contact_id, requested_services)
    VALUES (p_org, v_c, v_c, '[]'::jsonb);
  INSERT INTO asset_requests (organization_id, requester_id, for_contact_id, tier_id)
    VALUES (p_org, v_c, v_c, v_tier);
  INSERT INTO offboarding_requests (
    organization_id, contact_id, reason, last_working_day, access_termination_date, created_by
  ) VALUES (
    p_org, v_c, 'resignation', CURRENT_DATE, CURRENT_DATE, v_user
  );
  -- A catalog request: `detach` since migration 110 (its requester is a contact).
  INSERT INTO service_requests (organization_id, requester_id, catalog_item_id)
    VALUES (p_org, v_c, (SELECT id FROM catalog_items WHERE organization_id = p_org LIMIT 1));

  RETURN v_c;
END $fn$;

-- Assert the residue is gone and the history is not. Shared by T06 and T07, so
-- both paths are checked against the same definition — which is the point.
CREATE FUNCTION cp_assert_nothing_left_behind(p_test text, p_org uuid, p_ids uuid[])
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  r       record;
  v_count int;
  v_n     int := array_length(p_ids, 1);
BEGIN
  FOR r IN SELECT table_name FROM cp_classification WHERE disposition = 'delete' LOOP
    EXECUTE format('SELECT COUNT(*) FROM %I WHERE contact_id = ANY($1)', r.table_name)
      INTO v_count USING p_ids;
    ASSERT v_count = 0,
      format('%s: %s row(s) left behind in %s after the purge', p_test, v_count, r.table_name);
  END LOOP;

  SELECT COUNT(*) INTO v_count FROM item_links
   WHERE (a_type = 'contact' AND a_id = ANY(p_ids)) OR (b_type = 'contact' AND b_id = ANY(p_ids));
  ASSERT v_count = 0, format('%s: %s item link(s) left behind after the purge', p_test, v_count);

  -- The records that outlive the person are still there, with a null link.
  SELECT COUNT(*) INTO v_count FROM tickets
   WHERE organization_id = p_org AND contact_id IS NULL;
  ASSERT v_count = v_n,
    format('%s: expected %s detached ticket(s), found %s', p_test, v_n, v_count);

  SELECT COUNT(*) INTO v_count FROM projects
   WHERE organization_id = p_org AND contact_id IS NULL;
  ASSERT v_count = v_n,
    format('%s: expected %s detached project(s), found %s', p_test, v_n, v_count);

  SELECT COUNT(*) INTO v_count FROM contacts
   WHERE organization_id = p_org AND last_name = 'Reportee' AND reports_to_id IS NULL;
  ASSERT v_count = v_n,
    format('%s: the reporting line was destroyed rather than detached (%s of %s)',
           p_test, v_count, v_n);

  -- The assets themselves survived, detached: only the join rows went.
  SELECT COUNT(*) INTO v_count FROM assets
   WHERE organization_id = p_org AND contact_id IS NULL;
  ASSERT v_count = v_n,
    format('%s: expected %s detached asset(s), found %s', p_test, v_n, v_count);

  -- The request records: still there, link gone, and stamped with when the
  -- link went — so a reader can tell "this person was erased on that date"
  -- from "somebody never filled this in", which a bare NULL cannot say.
  --
  -- Driven off cp_erasure_stamps, so a column given a stamp in
  -- lib/contact-purge.ts without the fixture being extended fails here.
  FOR r IN SELECT table_name, column_name, stamp_column FROM cp_erasure_stamps LOOP
    EXECUTE format(
      'SELECT COUNT(*) FROM %I WHERE organization_id = $1 AND %I IS NULL AND %I IS NOT NULL',
      r.table_name, r.column_name, r.stamp_column)
      INTO v_count USING p_org;
    ASSERT v_count = v_n,
      format('%s: expected %s anonymised row(s) in %s.%s, found %s — the record was '
             'destroyed, kept its link, or was not stamped',
             p_test, v_n, r.table_name, r.column_name, v_count);
  END LOOP;

  -- Anonymised, not emptied: the substance of the record is still readable.
  SELECT COUNT(*) INTO v_count FROM offboarding_requests
   WHERE organization_id = p_org
     AND reason = 'resignation' AND last_working_day IS NOT NULL
     AND request_number IS NOT NULL;
  ASSERT v_count = v_n,
    format('%s: %s of %s offboarding record(s) kept their substance', p_test, v_count, v_n);
END $fn$;

-- --- T06: the single-contact path -------------------------------------------
DO $$
DECLARE
  v_org   uuid;
  v_c     uuid;
  r       record;
  v_rows  int := 0;
  v_n     int;
BEGIN
  INSERT INTO organizations (name) VALUES ('contact purge residue single') RETURNING id INTO v_org;
  v_c := cp_make_linked_contact(v_org, 'single');

  -- the route's statements: purgeContactLinkRows(client, [id]), then the
  -- contact, then the audit row, all in this transaction.
  FOR r IN SELECT table_name FROM cp_classification WHERE disposition = 'delete' LOOP
    EXECUTE format('DELETE FROM %I WHERE contact_id = ANY($1)', r.table_name) USING ARRAY[v_c];
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n;
  END LOOP;
  DELETE FROM item_links
   WHERE (a_type = 'contact' AND a_id = ANY(ARRAY[v_c])) OR (b_type = 'contact' AND b_id = ANY(ARRAY[v_c]));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  DELETE FROM contacts WHERE id = v_c;

  INSERT INTO audit_log (
    organization_id, actor_type, action, action_category, entity_type, entity_id,
    new_values, success
  ) VALUES (
    v_org, 'user', 'contact_purged', 'delete', 'contacts', v_c,
    jsonb_build_object('junction_rows', v_rows), true
  );

  -- One row per `delete` table went, so the count is the list's length. A table
  -- added to the list without the fixture being updated fails here.
  ASSERT v_rows = (SELECT COUNT(*) FROM cp_classification WHERE disposition = 'delete') + 4,
    format('T06: expected one row per delete-table plus four item links, removed %s', v_rows);

  PERFORM cp_assert_nothing_left_behind('T06', v_org, ARRAY[v_c]);

  -- The payload says how much went with the person.
  ASSERT (SELECT (new_values->>'junction_rows')::int FROM audit_log
           WHERE organization_id = v_org AND action = 'contact_purged') = v_rows,
    'T06: the audit payload does not record what else was removed';

  RAISE NOTICE 'T06 passed (single path leaves no residue and keeps the history)';
END $$;

-- --- T07: the bulk path, same fixture, same assertions ----------------------
DO $$
DECLARE
  v_org  uuid;
  v_a    uuid;
  v_b    uuid;
  v_ids  uuid[];
  r      record;
  v_rows int := 0;
  v_n    int;
BEGIN
  INSERT INTO organizations (name) VALUES ('contact purge residue bulk') RETURNING id INTO v_org;
  v_a := cp_make_linked_contact(v_org, 'bulka');
  v_b := cp_make_linked_contact(v_org, 'bulkb');
  v_ids := ARRAY[v_a, v_b];

  FOR r IN SELECT table_name FROM cp_classification WHERE disposition = 'delete' LOOP
    EXECUTE format('DELETE FROM %I WHERE contact_id = ANY($1)', r.table_name) USING v_ids;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_rows := v_rows + v_n;
  END LOOP;
  DELETE FROM item_links
   WHERE (a_type = 'contact' AND a_id = ANY(v_ids)) OR (b_type = 'contact' AND b_id = ANY(v_ids));
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_rows := v_rows + v_n;

  DELETE FROM contacts WHERE id = ANY(v_ids);

  ASSERT v_rows = 2 * ((SELECT COUNT(*) FROM cp_classification WHERE disposition = 'delete') + 4),
    format('T07: expected two rows per delete-table and eight item links, removed %s', v_rows);

  -- The assertion that matters: the bulk path leaves exactly as little behind
  -- as the single path. One shared list is what makes that true by
  -- construction rather than by both files being edited together.
  PERFORM cp_assert_nothing_left_behind('T07', v_org, v_ids);

  RAISE NOTICE 'T07 passed (bulk path leaves no residue either)';
END $$;

-- ===========================================================================
-- T08: the ratchet. Every foreign key referencing `contacts` must be
--      classified, and the classification must agree with the column's
--      nullability.
--
--      Adding a table that references `contacts` without deciding what a purge
--      does about it is the shape of this whole bug. It fails here, with the
--      column named, instead of becoming orphaned rows nobody sees.
-- ===========================================================================
DO $$
DECLARE
  v_missing text;
  v_stale   text;
  v_wrong   text;
BEGIN
  CREATE TEMP TABLE cp_catalog AS
  SELECT c.conrelid::regclass::text AS table_name,
         a.attname::text            AS column_name,
         a.attnotnull               AS not_null,
         c.confdeltype::text         AS on_delete
    FROM pg_constraint c
    JOIN unnest(c.conkey) k ON true
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k
   WHERE c.contype = 'f' AND c.confrelid = 'contacts'::regclass;

  -- The premise the dispositions rest on: every one of these is ON DELETE SET
  -- NULL. If a future migration makes one RESTRICT (which CLAUDE.md's FK rule
  -- would prefer), detaching stops working for it and the purge needs a
  -- different answer — so say so here rather than letting the reasoning rot.
  SELECT string_agg(table_name || '.' || column_name || ' (' || on_delete || ')', ', ')
    INTO v_wrong FROM cp_catalog WHERE on_delete <> 'n';
  ASSERT v_wrong IS NULL,
    format('T08: %s no longer uses ON DELETE SET NULL. The dispositions in '
           'lib/contact-purge.ts assume it; revisit them.', v_wrong);

  SELECT string_agg(table_name || '.' || column_name, ', ' ORDER BY table_name, column_name)
    INTO v_missing
    FROM cp_catalog cat
   WHERE NOT EXISTS (
     SELECT 1 FROM cp_classification cl
      WHERE cl.table_name = cat.table_name AND cl.column_name = cat.column_name);
  ASSERT v_missing IS NULL,
    format('T08: unclassified foreign key(s) to contacts: %s. Add them to '
           'CONTACT_LINK_COLUMNS in lib/contact-purge.ts and to T00, and decide '
           'whether a purge deletes the row or detaches it.', v_missing);

  SELECT string_agg(table_name || '.' || column_name, ', ' ORDER BY table_name, column_name)
    INTO v_stale
    FROM cp_classification cl
   WHERE NOT EXISTS (
     SELECT 1 FROM cp_catalog cat
      WHERE cat.table_name = cl.table_name AND cat.column_name = cl.column_name);
  ASSERT v_stale IS NULL,
    format('T08: the classification names foreign key(s) that no longer exist: %s', v_stale);

  -- The shape of the bug migration 100 fixed, checked against the live schema
  -- rather than against a list of its known instances.
  --
  -- Every foreign key to `contacts` is ON DELETE SET NULL (asserted above). On
  -- a NOT NULL column that is a contradiction: Postgres tries the UPDATE, the
  -- constraint rejects it, and the whole parent DELETE is refused. It is
  -- survivable in exactly one case — the purge DELETEs the row first, so there
  -- is nothing left to null — which is what `delete` means.
  --
  -- So: a NOT NULL foreign key to `contacts` must be classified `delete`.
  -- Anything else is a person somebody cannot erase, and it fails here with the
  -- column named instead of as a 500 in front of an admin.
  SELECT string_agg(cat.table_name || '.' || cat.column_name || ' (' || cl.disposition || ')',
                    ', ' ORDER BY cat.table_name, cat.column_name)
    INTO v_wrong
    FROM cp_catalog cat
    JOIN cp_classification cl
      ON cl.table_name = cat.table_name AND cl.column_name = cat.column_name
   WHERE cat.not_null AND cl.disposition <> 'delete';
  ASSERT v_wrong IS NULL,
    format('T08: %s — a NOT NULL column with an ON DELETE SET NULL foreign key to '
           'contacts makes the contact impossible to purge, because Postgres '
           'refuses the parent delete. Either the purge must DELETE the row '
           '(disposition `delete`) or the column must become nullable with an '
           'erasure stamp, the way migration 100 did it.', v_wrong);

  RAISE NOTICE 'T08 passed (% foreign keys to contacts classified, % of them NOT NULL and deleted)',
    (SELECT COUNT(*) FROM cp_catalog),
    (SELECT COUNT(*) FROM cp_catalog WHERE not_null);
END $$;

-- ===========================================================================
-- T09: the decision in migration 100, and the ways of getting it wrong.
--
-- A contact named on an access request, an asset request or an offboarding
-- request used to be impossible to delete. T06/T07 already show that the purge
-- now goes through and leaves a stamped, anonymised record; this test is about
-- the cheaper fixes that would ALSO make T06/T07 pass, and must not:
--
--   * dropping NOT NULL and stopping there. Then a null link is ambiguous
--     (erased, or never filled in?) and nothing stops a new request being
--     written with no requester at all. The CHECK is what rules that out, and
--     the first control below is an INSERT that must still be refused.
--   * keeping the stamp but letting it be cleared, which would un-explain an
--     already-anonymised row. The second control pins that.
--
-- The third control is the discriminator for the whole exercise: with the
-- stamping trigger disabled the purge is REFUSED again — the exact failure
-- admins used to get — so T06/T07 pass because of this mechanism and not
-- because the fixture happens to be purgeable.
-- ===========================================================================
DO $$
DECLARE
  v_org    uuid;
  v_c      uuid;
  v_u      uuid;
  v_tier   uuid;
  v_caught text;
  v_count  int;
  v_stamp  timestamptz;
  r        record;
BEGIN
  INSERT INTO organizations (name) VALUES ('contact purge erasure stamps') RETURNING id INTO v_org;
  INSERT INTO users (organization_id, email, first_name, last_name)
    VALUES (v_org, 'stamps@purge-test.example', 'Pat', 'Admin') RETURNING id INTO v_u;
  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, is_deleted, deleted_at)
    VALUES (v_org, 'employee', 'Stamp', 'Subject', true, NOW() - interval '1 day')
    RETURNING id INTO v_c;
  INSERT INTO asset_request_tiers (organization_id, name, category)
    VALUES (v_org, 'stamp-tier', 'laptop') RETURNING id INTO v_tier;

  INSERT INTO access_requests (organization_id, requester_id, for_contact_id, requested_services)
    VALUES (v_org, v_c, v_c, '[]'::jsonb);
  INSERT INTO asset_requests (organization_id, requester_id, for_contact_id, tier_id)
    VALUES (v_org, v_c, v_c, v_tier);
  INSERT INTO offboarding_requests (
    organization_id, contact_id, reason, last_working_day, access_termination_date, created_by
  ) VALUES (v_org, v_c, 'termination', CURRENT_DATE, CURRENT_DATE, v_u);

  -- Every stamp column named in the classification really exists, with the
  -- right type. A rename in the migration without one here would otherwise
  -- surface as a confusing failure further down.
  FOR r IN SELECT table_name, column_name, stamp_column FROM cp_erasure_stamps LOOP
    SELECT COUNT(*) INTO v_count
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = r.table_name
       AND column_name = r.stamp_column AND data_type = 'timestamp with time zone';
    ASSERT v_count = 1,
      format('T09: %s.%s is missing or not a timestamptz', r.table_name, r.stamp_column);
  END LOOP;

  -- --- the purge: the contact DELETE alone, because the FK does the rest ----
  DELETE FROM contacts WHERE id = v_c;

  SELECT COUNT(*) INTO v_count FROM contacts WHERE id = v_c;
  ASSERT v_count = 0, 'T09: the contact named on three requests still could not be purged';

  SELECT requester_erased_at INTO v_stamp FROM access_requests WHERE organization_id = v_org;
  ASSERT v_stamp IS NOT NULL, 'T09: the link was nulled without being stamped';
  ASSERT v_stamp > NOW() - interval '1 minute',
    format('T09: the stamp is not the time of the erasure (%s)', v_stamp);

  -- Control 1: an unexplained null is still refused, so the NOT NULL guarantee
  -- was replaced rather than given up.
  v_caught := 'no error';
  BEGIN
    INSERT INTO access_requests (organization_id, requester_id, for_contact_id, requested_services)
      VALUES (v_org, NULL, NULL, '[]'::jsonb);
    v_caught := 'ACCEPTED';
  EXCEPTION WHEN check_violation THEN v_caught := 'check_violation'; END;
  ASSERT v_caught = 'check_violation',
    format('T09: a request with no requester and no erasure stamp was %s — the '
           'migration dropped NOT NULL without replacing the guarantee', v_caught);

  -- Control 2: an anonymised row cannot be quietly un-explained.
  v_caught := 'no error';
  BEGIN
    UPDATE access_requests SET requester_erased_at = NULL WHERE organization_id = v_org;
    v_caught := 'ACCEPTED';
  EXCEPTION WHEN check_violation THEN v_caught := 'check_violation'; END;
  ASSERT v_caught = 'check_violation',
    format('T09: clearing the erasure stamp of an anonymised row was %s', v_caught);

  -- Control 3: the discriminator. Without the stamping trigger the CHECK has
  -- nothing to satisfy it, so the purge is refused again.
  EXECUTE 'ALTER TABLE access_requests DISABLE TRIGGER trg_access_requests_requester_erasure';
  EXECUTE 'ALTER TABLE access_requests DISABLE TRIGGER trg_access_requests_for_contact_erasure';

  INSERT INTO contacts (organization_id, contact_type, first_name, last_name, is_deleted, deleted_at)
    VALUES (v_org, 'employee', 'No', 'Trigger', true, NOW() - interval '1 day')
    RETURNING id INTO v_c;
  INSERT INTO access_requests (organization_id, requester_id, for_contact_id, requested_services)
    VALUES (v_org, v_c, v_c, '[]'::jsonb);

  v_caught := 'no error';
  BEGIN
    DELETE FROM contacts WHERE id = v_c;
    v_caught := 'DELETED';
  EXCEPTION WHEN check_violation THEN v_caught := 'check_violation'; END;

  EXECUTE 'ALTER TABLE access_requests ENABLE TRIGGER trg_access_requests_requester_erasure';
  EXECUTE 'ALTER TABLE access_requests ENABLE TRIGGER trg_access_requests_for_contact_erasure';

  ASSERT v_caught = 'check_violation',
    format('T09: with the stamping trigger off the purge was %s — so the trigger '
           'is not what makes it work, and this test is not testing it', v_caught);

  RAISE NOTICE 'T09 passed (requests anonymised and stamped; an unstamped null is still refused)';
END $$;

ROLLBACK;
