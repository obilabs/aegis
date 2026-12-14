-- Integration test: the audit log (core audit_logs) is append-only and
-- tamper-evident, on the schema Aegis installs.
--
-- Spec: openspec/changes/audit-log-append-only/proposal.md (D-058). Since the
-- move onto @obilabs/core the table, its hash chain and its guard triggers are
-- core's (sql/core/006_audit_logs.sql); this file proves they hold in an Aegis
-- database, plus Aegis's own aegis_audit_cascades links.
-- Run via: scripts/test-db.sh audit-immutability
--
-- These tests PROVE the guarantees rather than assert that the DDL exists:
-- every case performs the forbidden operation and checks what the database
-- does about it. T07 and T08 tamper with the table using the ELEVATED role
-- (disabling the guard trigger, which only the owner/superuser can do),
-- because a test that only tries what the application role can do would prove
-- nothing about detection.
--
-- core's verify_audit_logs_chain() walks the whole chain, so every count is
-- taken relative to the rows present when the test starts.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

DO $$
DECLARE
  v_org_id      uuid;
  v_before      bigint;
  v_id1         uuid;
  v_id2         uuid;
  v_id3         uuid;
  v_seq1        bigint;
  v_seq2        bigint;
  v_hash1       text;
  v_hash2       text;
  v_prev2       text;
  v_hv          smallint;
  v_caught      text;
  v_ok          boolean;
  v_break_id    uuid;
  v_reason      text;
  v_checked     bigint;
  v_count       int;
BEGIN
  INSERT INTO organizations (name) VALUES ('D-058 audit chain test org')
    RETURNING id INTO v_org_id;
  ASSERT v_org_id IS NOT NULL, 'Setup: could not create organisation';

  SELECT ok, checked_rows INTO v_ok, v_before FROM verify_audit_logs_chain();
  ASSERT v_ok, 'Setup: the chain was already broken before the test';

  -- =========================================================================
  -- T01: an ordinary append still works, and the database fills the chain
  --      framing itself (whatever the caller sends is overwritten).
  -- =========================================================================
  INSERT INTO audit_logs (organization_id, actor_type, action, action_category, target_type, target_name,
                          chain_seq, hash_version, record_hash)
    VALUES (v_org_id, 'account', 'test.append_one', 'create', 'ticket', 'T-1', 999999, 1, 'forged')
    RETURNING id, chain_seq, hash_version, record_hash INTO v_id1, v_seq1, v_hv, v_hash1;

  ASSERT v_id1 IS NOT NULL,                'T01: insert returned no id';
  ASSERT v_seq1 IS NOT NULL AND v_seq1 <> 999999, 'T01: chain_seq was not assigned by the database';
  ASSERT v_hv = 1,                         format('T01: expected hash_version 1, got %s', v_hv);
  ASSERT v_hash1 <> 'forged',              'T01: the caller''s record_hash was kept';
  ASSERT length(v_hash1) = 64,             format('T01: record_hash is not 64 hex chars: %s', v_hash1);

  -- =========================================================================
  -- T02: a second append links to the first, and the verifier walks it clean.
  -- =========================================================================
  INSERT INTO audit_logs (organization_id, actor_type, action, action_category, target_type)
    VALUES (v_org_id, 'account', 'test.append_two', 'update', 'ticket')
    RETURNING id, chain_seq, previous_hash, record_hash INTO v_id2, v_seq2, v_prev2, v_hash2;

  ASSERT v_prev2 = v_hash1,
    format('T02: previous_hash should be the first row''s record_hash. got=%s want=%s', v_prev2, v_hash1);
  ASSERT v_seq2 > v_seq1, 'T02: chain_seq did not advance';

  INSERT INTO audit_logs (organization_id, actor_type, action, action_category, target_type)
    VALUES (v_org_id, 'system', 'test.append_three', 'settings', 'audit_logs')
    RETURNING id INTO v_id3;

  SELECT ok, checked_rows, first_break_reason
    INTO v_ok, v_checked, v_reason
    FROM verify_audit_logs_chain();
  ASSERT v_ok, format('T02: verifier reported a break on a clean chain: %s', v_reason);
  ASSERT v_checked = v_before + 3, format('T02: expected %s rows checked, got %s', v_before + 3, v_checked);

  -- =========================================================================
  -- T03: UPDATE is refused, by the database, with a clear error.
  -- =========================================================================
  v_caught := 'no error';
  BEGIN
    UPDATE audit_logs SET action = 'test.tampered' WHERE id = v_id1;
    v_caught := 'UPDATE SUCCEEDED (BAD)';
  EXCEPTION WHEN integrity_constraint_violation THEN
    v_caught := SQLERRM;
  END;
  ASSERT v_caught LIKE '%append-only%' AND v_caught LIKE '%UPDATE refused%',
    format('T03: expected an append-only UPDATE refusal, got: %s', v_caught);

  -- The row is untouched, and the refusal was not a silent no-op.
  SELECT COUNT(*) INTO v_count FROM audit_logs WHERE id = v_id1 AND action = 'test.append_one';
  ASSERT v_count = 1, 'T03: the row changed despite the refusal';

  -- =========================================================================
  -- T04: DELETE is refused.
  -- =========================================================================
  v_caught := 'no error';
  BEGIN
    DELETE FROM audit_logs WHERE id = v_id2;
    v_caught := 'DELETE SUCCEEDED (BAD)';
  EXCEPTION WHEN integrity_constraint_violation THEN
    v_caught := SQLERRM;
  END;
  ASSERT v_caught LIKE '%append-only%' AND v_caught LIKE '%DELETE refused%',
    format('T04: expected an append-only DELETE refusal, got: %s', v_caught);

  SELECT COUNT(*) INTO v_count FROM audit_logs WHERE id = v_id2;
  ASSERT v_count = 1, 'T04: the row was deleted despite the refusal';

  -- =========================================================================
  -- T05: TRUNCATE is refused (the one statement that would erase the whole
  --      chain at once). CASCADE form, because a plain TRUNCATE is refused
  --      earlier for an unrelated reason: audit_logs is referenced by foreign
  --      keys (aegis_audit_cascades, cascade_revocation_queue), and Postgres
  --      checks that BEFORE firing TRUNCATE triggers. CASCADE removes that
  --      objection and reaches the guard, which is the control under test.
  -- =========================================================================
  v_caught := 'no error';
  BEGIN
    EXECUTE 'TRUNCATE TABLE audit_logs CASCADE';
    v_caught := 'TRUNCATE SUCCEEDED (BAD)';
  EXCEPTION WHEN integrity_constraint_violation THEN
    v_caught := SQLERRM;
  END;
  ASSERT v_caught LIKE '%append-only%' AND v_caught LIKE '%TRUNCATE refused%',
    format('T05: expected an append-only TRUNCATE refusal, got: %s', v_caught);

  -- =========================================================================
  -- T06: no role holds an explicit UPDATE/DELETE/TRUNCATE grant on the log.
  --      The ACL is core's and Aegis may not change it (check-core compares
  --      it). Core leaves it at the default, so the table owner keeps those
  --      privileges implicitly; the triggers in T03-T05, which a superuser
  --      also meets, are what refuse the change.
  -- =========================================================================
  SELECT COUNT(*) INTO v_count
    FROM pg_class c, aclexplode(c.relacl) a
   WHERE c.oid = 'audit_logs'::regclass
     AND a.privilege_type IN ('UPDATE', 'DELETE', 'TRUNCATE');
  ASSERT v_count = 0,
    format('T06: %s UPDATE/DELETE/TRUNCATE grant(s) present on audit_logs', v_count);

  -- =========================================================================
  -- T07: ELEVATED-ROLE TAMPER. Disable the guard trigger (owner-only), edit a
  --      row, and prove the verifier names that row.
  -- =========================================================================
  EXECUTE 'ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_reject_update_delete';
  UPDATE audit_logs SET target_name = 'quietly-rewritten' WHERE id = v_id1;
  EXECUTE 'ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_reject_update_delete';

  SELECT ok, first_break_id, first_break_reason
    INTO v_ok, v_break_id, v_reason
    FROM verify_audit_logs_chain();
  ASSERT NOT v_ok, 'T07: verifier did not notice an edited row';
  ASSERT v_break_id = v_id1,
    format('T07: verifier blamed the wrong row. got=%s want=%s', v_break_id, v_id1);
  ASSERT v_reason LIKE 'record_hash_mismatch%',
    format('T07: expected record_hash_mismatch, got: %s', v_reason);

  -- Put it back so T08 starts from a clean chain.
  EXECUTE 'ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_reject_update_delete';
  UPDATE audit_logs SET target_name = 'T-1' WHERE id = v_id1;
  EXECUTE 'ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_reject_update_delete';
  SELECT ok INTO v_ok FROM verify_audit_logs_chain();
  ASSERT v_ok, 'T07: restoring the original value did not restore the chain';

  -- =========================================================================
  -- T08: ELEVATED-ROLE DELETE. A removed row is still detected, because its
  --      successor points at a hash that is no longer in front of it.
  -- =========================================================================
  EXECUTE 'ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_reject_update_delete';
  DELETE FROM audit_logs WHERE id = v_id2;
  EXECUTE 'ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_reject_update_delete';

  SELECT COUNT(*) INTO v_count FROM audit_logs WHERE id = v_id2;
  ASSERT v_count = 0, 'T08: setup failed, the row was not actually removed';

  SELECT ok, first_break_id, first_break_reason
    INTO v_ok, v_break_id, v_reason
    FROM verify_audit_logs_chain();
  ASSERT NOT v_ok, 'T08: verifier did not notice a deleted row';
  ASSERT v_break_id = v_id3,
    format('T08: break should be reported at the successor row. got=%s want=%s', v_break_id, v_id3);
  ASSERT v_reason LIKE 'chain_link_mismatch%',
    format('T08: expected chain_link_mismatch, got: %s', v_reason);

  RAISE NOTICE 'T01-T08 passed (append, chain, UPDATE/DELETE/TRUNCATE refused, no extra grants, tamper + delete detected)';
END $$;

-- The T08 deletion broke the chain on purpose; nothing after it may depend
-- on the chain, so start the rest from a clean transaction.
ROLLBACK;
BEGIN;

-- ===========================================================================
-- T09: the canonical payload is UNAMBIGUOUS. Two rows whose free-text fields
--      differ only in where a '|' sits must hash differently.
-- ===========================================================================
DO $$
DECLARE
  v_a text;
  v_b text;
BEGIN
  v_a := audit_logs_hash_field('a|b') || audit_logs_hash_field('c');
  v_b := audit_logs_hash_field('a') || audit_logs_hash_field('b|c');
  ASSERT v_a <> v_b,
    format('T09: field encoding is ambiguous: %s == %s', v_a, v_b);

  -- NULL and the empty string are distinct inputs and must stay distinct.
  ASSERT audit_logs_hash_field(NULL) = '-1:', 'T09: NULL encoding changed';
  ASSERT audit_logs_hash_field('')   = '0:',  'T09: empty-string encoding changed';

  RAISE NOTICE 'T09 passed (length-prefixed payload is unambiguous)';
END $$;

-- ===========================================================================
-- T10: a row cannot claim a hash version the chain does not know, even with
--      the chain trigger out of the way: the CHECK refuses anything but 1.
-- ===========================================================================
DO $$
DECLARE
  v_org_id uuid;
  v_caught text;
BEGIN
  INSERT INTO organizations (name) VALUES ('D-058 hash version test org') RETURNING id INTO v_org_id;

  v_caught := 'no error';
  BEGIN
    EXECUTE 'ALTER TABLE audit_logs DISABLE TRIGGER audit_logs_chain_before_insert';
    BEGIN
      INSERT INTO audit_logs (organization_id, actor_type, action, chain_seq, hash_version, record_hash)
        VALUES (v_org_id, 'system', 'test.forged_legacy',
                nextval('audit_logs_chain_seq'), 0, repeat('a', 64));
      v_caught := 'INSERT SUCCEEDED (BAD)';
    EXCEPTION WHEN check_violation THEN
      v_caught := 'check_violation';
    END;
    EXECUTE 'ALTER TABLE audit_logs ENABLE TRIGGER audit_logs_chain_before_insert';
  END;

  ASSERT v_caught = 'check_violation',
    format('T10: expected check_violation for hash_version 0, got: %s', v_caught);

  RAISE NOTICE 'T10 passed (hash_version is fixed by the CHECK)';
END $$;

-- ===========================================================================
-- T11: the hash really does cover every column it claims to. For each of the
--      16 fields in core's canonical payload v1, change ONLY that field and
--      check the recomputed hash changes.
--
--      Done by round-tripping the row through jsonb rather than by UPDATEing
--      the table, so no guard trigger has to be disabled.
-- ===========================================================================
DO $$
DECLARE
  v_org    uuid;
  v_id     uuid;
  v_base   text;
  v_new    text;
  v_field  text;
  v_value  jsonb;
  v_uncovered text := '';
  v_mutations jsonb;
BEGIN
  INSERT INTO organizations (name) VALUES ('D-058 hash coverage test org')
    RETURNING id INTO v_org;

  INSERT INTO audit_logs (
    organization_id, actor_type, actor_id, actor_email, actor_ip, action, action_category,
    target_type, target_id, target_name, changes_before, changes_after, outcome
  ) VALUES (
    v_org, 'account', gen_random_uuid(), 'a@b.c', '10.0.0.1', 'test.coverage_base', 'update',
    'ticket', gen_random_uuid()::text, 'T-cov', '{"o":1}'::jsonb, '{"n":1}'::jsonb, 'success'
  ) RETURNING id INTO v_id;

  SELECT record_hash INTO v_base FROM audit_logs WHERE id = v_id;

  v_mutations := jsonb_build_object(
    'id',              to_jsonb(gen_random_uuid()),
    'organization_id', to_jsonb(gen_random_uuid()),
    'actor_type',      to_jsonb('api_key'::text),
    'actor_id',        to_jsonb(gen_random_uuid()),
    'actor_email',     to_jsonb('x@y.z'::text),
    'actor_ip',        to_jsonb('10.0.0.9'::text),
    'action',          to_jsonb('test.coverage_other'::text),
    'action_category', to_jsonb('view'::text),
    'target_type',     to_jsonb('asset'::text),
    'target_id',       to_jsonb(gen_random_uuid()::text),
    'target_name',     to_jsonb('renamed'::text),
    'changes_before',  '{"o":2}'::jsonb,
    'changes_after',   '{"n":2}'::jsonb,
    'outcome',         to_jsonb('failure'::text),
    'created_at',      to_jsonb((SELECT created_at + interval '1 microsecond' FROM audit_logs WHERE id = v_id)),
    'previous_hash',   to_jsonb(repeat('f', 64))
  );

  FOR v_field, v_value IN SELECT * FROM jsonb_each(v_mutations) LOOP
    SELECT audit_logs_record_hash(
             jsonb_populate_record(a, to_jsonb(a) || jsonb_build_object(v_field, v_value)))
      INTO v_new
      FROM audit_logs a
     WHERE a.id = v_id;

    IF v_new = v_base THEN
      v_uncovered := v_uncovered || ' ' || v_field;
    END IF;
  END LOOP;

  ASSERT v_uncovered = '',
    format('T11: these columns are NOT covered by the hash:%s', v_uncovered);

  ASSERT (SELECT COUNT(*) FROM jsonb_object_keys(v_mutations)) = 16,
    'T11: the mutation set must cover all 16 fields of canonical payload v1';

  RAISE NOTICE 'T11 passed (all 16 payload v1 fields change the hash)';
END $$;

-- =========================================================================
-- T12: values containing double quotes and backslashes are logged, hash, and
--      verify. JSON text escapes both; the hash reads the payload as UTF-8.
-- =========================================================================
DO $$
DECLARE
  v_org_id    uuid;
  v_before    bigint;
  v_id        uuid;
  v_hash      text;
  v_ok        boolean;
  v_reason    text;
  v_checked   bigint;
  v_row       audit_logs;
BEGIN
  INSERT INTO organizations (name) VALUES ('F205 audit quoting test org')
    RETURNING id INTO v_org_id;
  SELECT checked_rows INTO v_before FROM verify_audit_logs_chain();

  INSERT INTO audit_logs (organization_id, actor_type, action, action_category, target_type,
                          target_name, changes_before, changes_after)
    VALUES (v_org_id, 'account', 'test.quotes', 'update', 'kb_category',
            'C:\Shares\"Runbooks"',
            jsonb_build_object('parent', 'Network'),
            jsonb_build_object('reason', 'parent "Network" deleted', 'path', 'a\b'))
    RETURNING id, record_hash INTO v_id, v_hash;
  ASSERT v_id IS NOT NULL, 'T12: a row with quotes and backslashes was not inserted';
  ASSERT length(v_hash) = 64, 'T12: record_hash was not computed';

  INSERT INTO audit_logs (organization_id, actor_type, action, action_category, target_type, target_name)
    VALUES (v_org_id, 'account', 'test.plain', 'create', 'ticket', 'Plain name')
    RETURNING * INTO v_row;
  ASSERT v_row.record_hash = encode(sha256(convert_to(audit_logs_canonical_payload_v1(v_row), 'UTF8')), 'hex'),
    'T12: the stored hash is not sha256 of the canonical payload';

  SELECT ok, checked_rows, first_break_reason INTO v_ok, v_checked, v_reason
    FROM verify_audit_logs_chain();
  ASSERT v_ok, format('T12: verifier reported a break: %s', v_reason);
  ASSERT v_checked = v_before + 2, format('T12: expected %s rows checked, got %s', v_before + 2, v_checked);

  RAISE NOTICE 'T12 passed (quotes and backslashes are logged and verify)';
END $$;

-- =========================================================================
-- T13: aegis_audit_cascades, the link from a cascade revocation's child audit
--      rows to the cascade, is append-only too, and holds only real rows.
-- =========================================================================
DO $$
DECLARE
  v_org     uuid;
  v_person  uuid;
  v_account uuid;
  v_key     uuid;
  v_queue   uuid;
  v_audit   uuid;
  v_caught  text;
BEGIN
  INSERT INTO organizations (name) VALUES ('Cascade link test org') RETURNING id INTO v_org;
  INSERT INTO people (organization_id, person_type, first_name, email)
    VALUES (v_org, 'staff', 'Ada', 'ada@cascade-link.test') RETURNING id INTO v_person;
  INSERT INTO accounts (organization_id, person_id, email, status)
    VALUES (v_org, v_person, 'ada@cascade-link.test', 'active') RETURNING id INTO v_account;
  INSERT INTO api_keys (organization_id, name, key_type, key_prefix, key_hash)
    VALUES (v_org, 'MSP', 'mtp_pairing', 'aegis_t13', 'hash-t13') RETURNING id INTO v_key;
  INSERT INTO cascade_revocation_queue (pairing_key_id, organization_id, actor_user_id, reason)
    VALUES (v_key, v_org, v_account, 't13') RETURNING id INTO v_queue;
  INSERT INTO audit_logs (organization_id, actor_type, actor_id, action, target_type, target_id)
    VALUES (v_org, 'account', v_account, 'api_key.cascade_revoke', 'api_key', v_key::text)
    RETURNING id INTO v_audit;

  INSERT INTO aegis_audit_cascades (audit_log_id, cascade_id) VALUES (v_audit, v_queue);

  v_caught := 'no error';
  BEGIN
    UPDATE aegis_audit_cascades SET cascade_id = v_queue WHERE audit_log_id = v_audit;
    v_caught := 'UPDATE SUCCEEDED (BAD)';
  EXCEPTION WHEN integrity_constraint_violation THEN v_caught := SQLERRM;
  END;
  ASSERT v_caught LIKE '%append-only%UPDATE%', format('T13: link UPDATE not refused: %s', v_caught);

  v_caught := 'no error';
  BEGIN
    DELETE FROM aegis_audit_cascades WHERE audit_log_id = v_audit;
    v_caught := 'DELETE SUCCEEDED (BAD)';
  EXCEPTION WHEN integrity_constraint_violation THEN v_caught := SQLERRM;
  END;
  ASSERT v_caught LIKE '%append-only%DELETE%', format('T13: link DELETE not refused: %s', v_caught);

  v_caught := 'no error';
  BEGIN
    EXECUTE 'TRUNCATE aegis_audit_cascades';
    v_caught := 'TRUNCATE SUCCEEDED (BAD)';
  EXCEPTION WHEN integrity_constraint_violation THEN v_caught := SQLERRM;
  END;
  ASSERT v_caught LIKE '%append-only%TRUNCATE%', format('T13: link TRUNCATE not refused: %s', v_caught);

  v_caught := 'no error';
  BEGIN
    INSERT INTO aegis_audit_cascades (audit_log_id, cascade_id) VALUES (gen_random_uuid(), v_queue);
    v_caught := 'INSERT SUCCEEDED (BAD)';
  EXCEPTION WHEN foreign_key_violation THEN v_caught := 'fk';
  END;
  ASSERT v_caught = 'fk', format('T13: a link to no audit row was accepted: %s', v_caught);

  RAISE NOTICE 'T13 passed (cascade links are append-only and point at real rows)';
END $$;

ROLLBACK;
