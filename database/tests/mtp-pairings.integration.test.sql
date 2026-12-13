-- Integration test: MTP pairing keys in api_keys (key_type 'mtp_pairing').
--
-- Spec: openspec/changes/mtp-phase1/proposal.md (D72)
-- Run via: apps/aegis/scripts/test-db.sh mtp-pairings
--
-- Tests the schema-side guarantees the verifyPairingKey() / issuePairing() /
-- revokePairing() helpers in lib/mtp-pairings.ts depend on: unique active
-- lookup by hash, key_type CHECK, revocation, FK to the organization.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

DO $$
DECLARE
  v_org_id uuid;
  v_person_id uuid;
  v_user_id uuid;
  v_pairing_id uuid;
  v_count int;
  v_hash text := 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
BEGIN
  INSERT INTO organizations (name) VALUES ('mtp pairings test org') RETURNING id INTO v_org_id;
  INSERT INTO people (organization_id, person_type, first_name, email)
    VALUES (v_org_id, 'staff', 'Pairer', 'mtp.pairer@local') RETURNING id INTO v_person_id;
  INSERT INTO accounts (organization_id, person_id, email, status)
    VALUES (v_org_id, v_person_id, 'mtp.pairer@local', 'active') RETURNING id INTO v_user_id;

  -- T01: insert an active pairing (the statement issuePairing() runs)
  INSERT INTO api_keys (organization_id, name, key_hash, key_prefix, scopes, rate_limit_per_minute,
                        created_by, key_type, account_id, pairing_window_expires_at)
    VALUES (v_org_id, 'Test MSP', v_hash, 'aegis_aaaaaa', ARRAY['tickets:read'], 500,
            v_user_id, 'mtp_pairing', NULL, NOW() + INTERVAL '15 minutes')
    RETURNING id INTO v_pairing_id;
  ASSERT v_pairing_id IS NOT NULL, 'T01: insert returned no id';

  -- T02: a new pairing is active (not revoked) and not yet paired; scopes as given
  DO $inner$
  DECLARE ra timestamptz; pa timestamptz; sc text[];
  BEGIN
    SELECT revoked_at, paired_at, scopes INTO ra, pa, sc FROM api_keys
     WHERE key_hash = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
    IF ra IS NOT NULL THEN RAISE EXCEPTION 'T02 FAILED: a new pairing is revoked (%)', ra; END IF;
    IF pa IS NOT NULL THEN RAISE EXCEPTION 'T02 FAILED: a new pairing is already paired (%)', pa; END IF;
    IF sc <> ARRAY['tickets:read']::text[] THEN RAISE EXCEPTION 'T02 FAILED: scopes expected [tickets:read], got %', sc; END IF;
  END $inner$;

  -- T03: key_type CHECK rejects bogus values
  DO $inner$
  DECLARE caught text := 'no error';
  BEGIN
    BEGIN
      INSERT INTO api_keys (organization_id, name, key_hash, key_prefix, key_type)
        VALUES ((SELECT id FROM organizations WHERE name = 'mtp pairings test org'), 'x', 'b1', 'aegis_bb', 'maybe');
      caught := 'no error (BAD)';
    EXCEPTION WHEN check_violation THEN caught := 'check_violation';
    END;
    IF caught <> 'check_violation' THEN
      RAISE EXCEPTION 'T03 FAILED: expected check_violation, got %', caught;
    END IF;
  END $inner$;

  -- T04: lookup by hash on active pairing rows returns exactly one row
  SELECT COUNT(*) INTO v_count FROM api_keys
   WHERE key_hash = v_hash AND key_type = 'mtp_pairing' AND revoked_at IS NULL;
  ASSERT v_count = 1, format('T04 FAILED: expected 1 active row by hash, got %s', v_count);

  -- T05: revoke sets revoked_at + revoked_reason (the statement revokePairing() runs)
  UPDATE api_keys
     SET revoked_at = NOW(), revoked_reason = 'test-revoke'
   WHERE id = v_pairing_id AND organization_id = v_org_id
     AND key_type = 'mtp_pairing' AND revoked_at IS NULL;
  DO $inner$
  DECLARE ra timestamptz; rr text;
  BEGIN
    SELECT revoked_at, revoked_reason INTO ra, rr FROM api_keys
     WHERE key_hash = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
    IF ra IS NULL OR rr IS NULL THEN
      RAISE EXCEPTION 'T05 FAILED: revoke did not set both fields. revoked_at=%, reason=%', ra, rr;
    END IF;
  END $inner$;

  -- T06: the active filter verifyPairingKey() runs excludes the revoked row
  SELECT COUNT(*) INTO v_count FROM api_keys
   WHERE key_hash = v_hash AND key_type = 'mtp_pairing' AND revoked_at IS NULL;
  ASSERT v_count = 0, format('T06 FAILED: revoked pairing still matches active filter (count=%s)', v_count);

  -- T07: FK to organizations is ON DELETE RESTRICT: an organization that
  -- holds keys cannot be deleted out from under them.
  DO $inner$
  DECLARE v_action char;
  BEGIN
    SELECT confdeltype INTO v_action
      FROM pg_constraint
     WHERE conrelid = 'api_keys'::regclass
       AND conname = 'api_keys_organization_id_fkey';
    IF v_action IS DISTINCT FROM 'r' THEN
      RAISE EXCEPTION 'T07 FAILED: FK to organizations should be ON DELETE RESTRICT (r), got %', v_action;
    END IF;
  END $inner$;

  -- T08: scopes column accepts several scopes
  INSERT INTO api_keys (organization_id, name, key_hash, key_prefix, key_type, scopes)
    VALUES (v_org_id, 'Wide-scope MSP', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
            'aegis_cccccc', 'mtp_pairing', ARRAY['tickets:read', 'assets:read', 'documents:read']);
  DO $inner$
  DECLARE sc text[];
  BEGIN
    SELECT scopes INTO sc FROM api_keys
     WHERE key_hash = 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc';
    IF array_length(sc, 1) <> 3 THEN RAISE EXCEPTION 'T08 FAILED: expected 3 scopes, got %', sc; END IF;
  END $inner$;

  RAISE NOTICE '✓ All MTP pairings integration tests passed (T01-T08)';
END $$;

ROLLBACK;
