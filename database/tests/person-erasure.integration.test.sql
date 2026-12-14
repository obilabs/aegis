-- Integration test: erasing a person (aegis_erase_person).
--
-- Run via: apps/aegis/scripts/test-db.sh person-erasure
--
-- People, their accounts and companies are never hard-deleted: a person is
-- soft-deleted (deleted_at) and history keeps pointing at them. Removing what
-- Aegis holds about a person is an erasure an administrator runs:
-- aegis_erase_person(person, erased_by) clears the Aegis-only rows about the
-- person, then core erase_person() blanks the person, closes their account and
-- writes one audit_logs row. This file shows:
--
--   T01  a person who is not soft-deleted is refused
--   T02  a person on legal hold is refused (constraint aegis_person_legal_hold)
--   T03  nobody erases themselves
--   T04  an actor who is not an owner or admin is refused
--   T05  an admin erasing a soft-deleted person: the Aegis-only rows go, the
--        history rows stay and point at the anonymised person, the account is
--        closed, and the audit row returned as audit_log_id exists
--   T06  an erasure whose audit write fails erases nothing
--   T07  a person is erased once
--   T08  an owner's person is erased only by an owner
--
-- Every refusal is checked by its SQLSTATE and that nothing changed. Each
-- check names what would make it fail if the behaviour were removed.
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

-- Fixtures: people, their accounts, and role grants.
CREATE FUNCTION pg_temp.t_person(p_org uuid, p_first text, p_email text DEFAULT NULL, p_type text DEFAULT 'staff', p_company uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO people (organization_id, person_type, company_id, first_name, email)
  VALUES (p_org, p_type, p_company, p_first, p_email) RETURNING id $$;
CREATE FUNCTION pg_temp.t_account(p_person uuid, p_email text)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO accounts (organization_id, person_id, email, status)
  SELECT organization_id, id, p_email, 'active' FROM people WHERE id = p_person RETURNING id $$;
CREATE FUNCTION pg_temp.t_grant(p_account uuid, p_role text, p_by uuid)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO account_roles (account_id, role_id, granted_by)
  SELECT a.id, r.id, p_by FROM accounts a JOIN roles r ON r.organization_id = a.organization_id
   WHERE a.id = p_account AND r.name = p_role $$;

CREATE TEMP TABLE pe_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.pe_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM pe_fx WHERE k = p_k $$;

-- The organization: owner Olive, admin Adam, technician Tess; Carl and Dora,
-- contacts at a customer with portal accounts; Hank, on legal hold.
DO $$
DECLARE
  o uuid; co uuid; team uuid; asset uuid; tkt uuid;
  p_olive uuid; p_adam uuid; p_tess uuid; p_carl uuid; p_dora uuid; p_hank uuid;
  a_olive uuid; a_adam uuid; a_tess uuid; a_carl uuid; a_dora uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('person erasure test org') RETURNING id INTO o;
  INSERT INTO companies (organization_id, name, company_type) VALUES (o, 'Erasure Customer', 'customer') RETURNING id INTO co;

  p_olive := pg_temp.t_person(o, 'Olive', 'olive@pe.example');
  p_adam  := pg_temp.t_person(o, 'Adam',  'adam@pe.example');
  p_tess  := pg_temp.t_person(o, 'Tess',  'tess@pe.example');
  p_carl  := pg_temp.t_person(o, 'Carl',  'carl@pe.example', 'contact', co);
  p_dora  := pg_temp.t_person(o, 'Dora',  'dora@pe.example', 'contact', co);
  p_hank  := pg_temp.t_person(o, 'Hank',  'hank@pe.example', 'contact', co);
  a_olive := pg_temp.t_account(p_olive, 'olive@pe.example');
  a_adam  := pg_temp.t_account(p_adam,  'adam@pe.example');
  a_tess  := pg_temp.t_account(p_tess,  'tess@pe.example');
  a_carl  := pg_temp.t_account(p_carl,  'carl@pe.example');
  a_dora  := pg_temp.t_account(p_dora,  'dora@pe.example');
  PERFORM pg_temp.t_grant(a_olive, 'owner', NULL);        -- the bootstrap owner
  PERFORM pg_temp.t_grant(a_adam,  'admin', a_olive);
  PERFORM pg_temp.t_grant(a_tess,  'technician', a_olive);
  PERFORM pg_temp.t_grant(a_carl,  'member', a_olive);

  -- What Aegis holds about Carl (and Dora), and history that names him.
  -- The directory flags and tags are core's (people); legal_hold stays Aegis's.
  UPDATE people SET is_vip = true, is_primary_contact = true, is_technical_contact = true,
                    is_billing_contact = true, tags = ARRAY['vip'] WHERE id = p_carl;
  INSERT INTO aegis_person_details (person_id) VALUES (p_carl);
  INSERT INTO aegis_person_details (person_id, legal_hold) VALUES (p_hank, true);
  INSERT INTO teams (organization_id, name) VALUES (o, 'Erasure team') RETURNING id INTO team;
  INSERT INTO team_members (team_id, contact_id) VALUES (team, p_carl), (team, p_dora), (team, p_hank);
  INSERT INTO team_members (team_id, user_id) VALUES (team, a_carl);
  INSERT INTO kb_contributors (organization_id, contact_id, display_name) VALUES (o, p_carl, 'Carl C.');
  INSERT INTO assets (organization_id, name) VALUES (o, 'Carl''s laptop') RETURNING id INTO asset;
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'asset', asset, 'contact', p_carl, 'owner');
  INSERT INTO tickets (organization_id, subject, contact_id, created_by) VALUES (o, 'Carl''s printer', p_carl, a_carl) RETURNING id INTO tkt;
  INSERT INTO auth_sessions (account_id, token, expires_at, product, client_kind, sign_in_method)
  VALUES (a_carl, 'pe-session-carl', now() + interval '1 day', 'aegis', 'web', 'credential');

  INSERT INTO pe_fx VALUES
    ('org', o), ('team', team), ('asset', asset), ('ticket', tkt),
    ('p_olive', p_olive), ('p_adam', p_adam), ('p_tess', p_tess), ('p_carl', p_carl), ('p_dora', p_dora), ('p_hank', p_hank),
    ('a_olive', a_olive), ('a_adam', a_adam), ('a_tess', a_tess), ('a_carl', a_carl), ('a_dora', a_dora);
END $$;

-- What is left of Carl that only Aegis holds. Every erasure check reads it.
CREATE FUNCTION pg_temp.pe_aegis_rows(p_person uuid, p_account uuid) RETURNS int LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM team_members WHERE contact_id = p_person OR user_id = p_account)::int
       + (SELECT count(*) FROM kb_contributors WHERE contact_id = p_person)::int
       + (SELECT count(*) FROM aegis_person_details WHERE person_id = p_person)::int
       + (SELECT count(*) FROM item_links WHERE (a_type = 'contact' AND a_id = p_person) OR (b_type = 'contact' AND b_id = p_person))::int
$$;

-- ===========================================================================
-- T01: a person who is not soft-deleted is refused, and nothing is removed.
--      Fails if erasure stops requiring deleted_at first.
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error'; v_before int;
BEGIN
  v_before := pg_temp.pe_aegis_rows(pg_temp.pe_v('p_carl'), pg_temp.pe_v('a_carl'));
  ASSERT v_before = 5, format('T01: fixture expected 5 Aegis rows about Carl, got %s', v_before);
  BEGIN
    PERFORM aegis_erase_person(pg_temp.pe_v('p_carl'), pg_temp.pe_v('a_adam'));
  EXCEPTION WHEN check_violation THEN v_state := 'check_violation';
  END;
  ASSERT v_state = 'check_violation', format('T01: erasing a person who is not deleted gave %s', v_state);
  ASSERT pg_temp.pe_aegis_rows(pg_temp.pe_v('p_carl'), pg_temp.pe_v('a_carl')) = v_before,
    'T01: a refused erasure removed Aegis rows';
  ASSERT (SELECT erased_at IS NULL AND first_name = 'Carl' FROM people WHERE id = pg_temp.pe_v('p_carl')),
    'T01: a refused erasure blanked the person';
  RAISE NOTICE 'T01 passed (a person who is not soft-deleted is refused)';
END $$;

-- ===========================================================================
-- T02: legal hold refuses erasure, named by its constraint.
--      Fails if the legal_hold check in aegis_erase_person is removed (core
--      erase_person would then erase Hank).
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error'; v_constraint text;
BEGIN
  UPDATE people SET deleted_at = now(), deleted_by = pg_temp.pe_v('a_adam') WHERE id = pg_temp.pe_v('p_hank');
  BEGIN
    PERFORM aegis_erase_person(pg_temp.pe_v('p_hank'), pg_temp.pe_v('a_adam'));
  EXCEPTION WHEN check_violation THEN
    v_state := 'check_violation';
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
  END;
  ASSERT v_state = 'check_violation', format('T02: erasing a person on legal hold gave %s', v_state);
  ASSERT v_constraint = 'aegis_person_legal_hold', format('T02: refused under constraint %s', v_constraint);
  ASSERT (SELECT erased_at IS NULL AND first_name = 'Hank' FROM people WHERE id = pg_temp.pe_v('p_hank')),
    'T02: a person on legal hold was blanked';
  ASSERT EXISTS (SELECT 1 FROM team_members WHERE contact_id = pg_temp.pe_v('p_hank')),
    'T02: a person on legal hold lost their team membership';
  RAISE NOTICE 'T02 passed (legal hold refuses erasure)';
END $$;

-- ===========================================================================
-- T03: nobody erases themselves. Adam is soft-deleted as a person but his
--      admin account is still active.
--      Fails if core erase_person stops comparing the actor with the account.
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error'; v_msg text;
BEGIN
  UPDATE people SET deleted_at = now(), deleted_by = pg_temp.pe_v('a_olive') WHERE id = pg_temp.pe_v('p_adam');
  BEGIN
    PERFORM aegis_erase_person(pg_temp.pe_v('p_adam'), pg_temp.pe_v('a_adam'));
  EXCEPTION WHEN insufficient_privilege THEN v_state := 'insufficient_privilege'; v_msg := SQLERRM;
  END;
  ASSERT v_state = 'insufficient_privilege', format('T03: self-erasure gave %s', v_state);
  ASSERT v_msg LIKE '%nobody erases themselves%', format('T03: self-erasure refused with %s', v_msg);
  ASSERT (SELECT status FROM accounts WHERE id = pg_temp.pe_v('a_adam')) = 'active', 'T03: the admin''s account was closed';
  UPDATE people SET deleted_at = NULL, deleted_by = NULL WHERE id = pg_temp.pe_v('p_adam');
  RAISE NOTICE 'T03 passed (nobody erases themselves)';
END $$;

-- ===========================================================================
-- T04: a technician (no owner or admin role) is refused.
--      Fails if erasure stops requiring an active owner or admin.
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error';
BEGIN
  UPDATE people SET deleted_at = now(), deleted_by = pg_temp.pe_v('a_adam') WHERE id = pg_temp.pe_v('p_carl');
  BEGIN
    PERFORM aegis_erase_person(pg_temp.pe_v('p_carl'), pg_temp.pe_v('a_tess'));
  EXCEPTION WHEN insufficient_privilege THEN v_state := 'insufficient_privilege';
  END;
  ASSERT v_state = 'insufficient_privilege', format('T04: a technician erasing gave %s', v_state);
  ASSERT pg_temp.pe_aegis_rows(pg_temp.pe_v('p_carl'), pg_temp.pe_v('a_carl')) = 5,
    'T04: a refused erasure removed Aegis rows';
  ASSERT (SELECT erased_at IS NULL FROM people WHERE id = pg_temp.pe_v('p_carl')), 'T04: a technician erased a person';
  RAISE NOTICE 'T04 passed (only an owner or admin erases)';
END $$;

-- ===========================================================================
-- T05: an admin erases soft-deleted Carl.
--      The Aegis-only rows go (fails if aegis_erase_person stops clearing
--      team_members, kb_contributors, aegis_person_details or the 'contact'
--      ends of item_links); history stays pointing at the anonymised person
--      (fails if the ticket loses contact_id or the person row is removed);
--      the returned audit_log_id names a real person.erase row.
-- ===========================================================================
DO $$
DECLARE
  v_result jsonb; v_audit audit_logs; v_person people; v_account accounts;
  p uuid := pg_temp.pe_v('p_carl'); a uuid := pg_temp.pe_v('a_carl');
BEGIN
  v_result := aegis_erase_person(p, pg_temp.pe_v('a_adam'));

  -- Aegis-only rows about Carl are gone.
  ASSERT pg_temp.pe_aegis_rows(p, a) = 0, format('T05: %s Aegis rows about Carl are left', pg_temp.pe_aegis_rows(p, a));
  ASSERT (v_result -> 'removed' ->> 'team_members')::int = 2, format('T05: removed %s', v_result -> 'removed');
  ASSERT (v_result -> 'removed' ->> 'kb_contributors')::int = 1, format('T05: removed %s', v_result -> 'removed');
  ASSERT (v_result -> 'removed' ->> 'aegis_person_details')::int = 1, format('T05: removed %s', v_result -> 'removed');
  ASSERT (v_result -> 'removed' ->> 'item_links')::int = 1, format('T05: removed %s', v_result -> 'removed');
  -- Nobody else's rows went with them.
  ASSERT (SELECT count(*) FROM team_members WHERE team_id = pg_temp.pe_v('team')) = 2, 'T05: other team members were removed';
  ASSERT EXISTS (SELECT 1 FROM assets WHERE id = pg_temp.pe_v('asset')), 'T05: the linked asset was removed';

  -- The person stays, anonymised; history still points at them.
  SELECT * INTO v_person FROM people WHERE id = p;
  ASSERT v_person.id IS NOT NULL, 'T05: the person row was deleted';
  ASSERT v_person.erased_at IS NOT NULL AND v_person.erased_by = pg_temp.pe_v('a_adam'), 'T05: erased_at / erased_by not set';
  ASSERT v_person.first_name IS NULL AND v_person.email IS NULL AND v_person.company_id IS NULL, 'T05: the person still has their details';
  ASSERT person_display_name(v_person) = 'Deleted user', format('T05: shown as %s', person_display_name(v_person));
  ASSERT NOT v_person.is_vip AND NOT v_person.is_primary_contact AND NOT v_person.is_technical_contact
     AND NOT v_person.is_billing_contact AND v_person.tags = '{}', 'T05: the directory flags or tags survived';
  ASSERT (SELECT contact_id FROM tickets WHERE id = pg_temp.pe_v('ticket')) = p, 'T05: the ticket lost its contact';
  ASSERT (SELECT created_by FROM tickets WHERE id = pg_temp.pe_v('ticket')) = a, 'T05: the ticket lost its creator';

  -- The account is closed, its sign-in material and roles removed.
  SELECT * INTO v_account FROM accounts WHERE id = a;
  ASSERT v_account.status = 'deleted', format('T05: account status %s', v_account.status);
  ASSERT v_account.email LIKE 'erased-%@erased.invalid', format('T05: account email %s', v_account.email);
  ASSERT v_account.name = 'Deleted user', format('T05: account name %s', v_account.name);
  ASSERT NOT EXISTS (SELECT 1 FROM auth_sessions WHERE account_id = a), 'T05: a session of the erased account survived';
  ASSERT NOT EXISTS (SELECT 1 FROM account_roles WHERE account_id = a), 'T05: a role of the erased account survived';

  -- One audit row, the one returned.
  ASSERT v_result ? 'audit_log_id', format('T05: result has no audit_log_id: %s', v_result);
  SELECT * INTO v_audit FROM audit_logs WHERE id = (v_result ->> 'audit_log_id')::uuid;
  ASSERT v_audit.id IS NOT NULL, 'T05: audit_log_id names no audit_logs row';
  ASSERT v_audit.action = 'person.erase', format('T05: audit action %s', v_audit.action);
  ASSERT v_audit.target_id = p::text AND v_audit.target_type = 'person', 'T05: the audit row names someone else';
  ASSERT v_audit.actor_id = pg_temp.pe_v('a_adam') AND v_audit.actor_type = 'account', 'T05: the audit row names the wrong actor';
  ASSERT v_audit.target_name = 'Deleted user', format('T05: the audit row keeps the name %s', v_audit.target_name);
  ASSERT v_audit.changes_after::text NOT LIKE '%Carl%', 'T05: the audit row keeps the erased name';
  ASSERT (SELECT count(*) FROM audit_logs WHERE action = 'person.erase' AND target_id = p::text) = 1,
    'T05: expected exactly one person.erase row';
  RAISE NOTICE 'T05 passed (erased: Aegis rows gone, history kept, account closed, audited)';
END $$;

-- ===========================================================================
-- T06: an erasure whose audit write fails erases nothing. The failure is a
--      trigger that raises on the real audit_logs INSERT.
--      Fails if the Aegis deletes and the core erasure stop being one
--      statement (one transaction) with the audit write.
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error'; p uuid := pg_temp.pe_v('p_dora'); a uuid := pg_temp.pe_v('a_dora');
BEGIN
  UPDATE people SET deleted_at = now(), deleted_by = pg_temp.pe_v('a_adam') WHERE id = p;
  EXECUTE $f$
    CREATE FUNCTION pg_temp.pe_break_audit() RETURNS trigger LANGUAGE plpgsql AS $body$
    BEGIN
      IF NEW.action = 'person.erase' THEN
        RAISE EXCEPTION 'simulated audit write failure' USING ERRCODE = 'io_error';
      END IF;
      RETURN NEW;
    END $body$;
  $f$;
  EXECUTE 'CREATE TRIGGER pe_zz_break_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.pe_break_audit()';
  BEGIN
    PERFORM aegis_erase_person(p, pg_temp.pe_v('a_adam'));
  EXCEPTION WHEN io_error THEN v_state := SQLERRM;
  END;
  EXECUTE 'DROP TRIGGER pe_zz_break_audit ON audit_logs';

  ASSERT v_state = 'simulated audit write failure', format('T06: the failed audit write gave %s', v_state);
  ASSERT EXISTS (SELECT 1 FROM team_members WHERE contact_id = p), 'T06: an unrecorded erasure removed a team membership';
  ASSERT (SELECT erased_at IS NULL AND first_name = 'Dora' FROM people WHERE id = p), 'T06: an unrecorded erasure blanked the person';
  ASSERT (SELECT status FROM accounts WHERE id = a) = 'active', 'T06: an unrecorded erasure closed the account';
  RAISE NOTICE 'T06 passed (an erasure that cannot be audited erases nothing)';
END $$;

-- ===========================================================================
-- T07: a person is erased once.
--      Fails if erase_person stops refusing an erased person (a second
--      erasure would write a second audit row).
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error';
BEGIN
  BEGIN
    PERFORM aegis_erase_person(pg_temp.pe_v('p_carl'), pg_temp.pe_v('a_olive'));
  EXCEPTION WHEN check_violation THEN v_state := 'check_violation';
  END;
  ASSERT v_state = 'check_violation', format('T07: erasing twice gave %s', v_state);
  ASSERT (SELECT count(*) FROM audit_logs WHERE action = 'person.erase' AND target_id = pg_temp.pe_v('p_carl')::text) = 1,
    'T07: a second erasure was audited';
  RAISE NOTICE 'T07 passed (a person is erased once)';
END $$;

-- ===========================================================================
-- T08: an owner's person is erased only by an owner. Owen is a second owner
--      (so the last-owner rule is not what refuses); admin Adam is refused,
--      owner Olive succeeds.
--      Fails if aegis_erase_person stops checking the actor against an
--      owner's account (core would let any admin remove the owner role).
-- ===========================================================================
DO $$
DECLARE v_state text := 'no error'; v_msg text; p uuid; a uuid;
BEGIN
  p := pg_temp.t_person(pg_temp.pe_v('org'), 'Owen', 'owen@pe.example');
  a := pg_temp.t_account(p, 'owen@pe.example');
  PERFORM pg_temp.t_grant(a, 'owner', pg_temp.pe_v('a_olive'));
  UPDATE people SET deleted_at = now(), deleted_by = pg_temp.pe_v('a_olive') WHERE id = p;
  BEGIN
    PERFORM aegis_erase_person(p, pg_temp.pe_v('a_adam'));
  EXCEPTION WHEN insufficient_privilege THEN v_state := 'insufficient_privilege'; v_msg := SQLERRM;
  END;
  ASSERT v_state = 'insufficient_privilege', format('T08: an admin erasing an owner gave %s', v_state);
  ASSERT v_msg LIKE '%only an owner erases an owner%', format('T08: refused with %s', v_msg);
  ASSERT EXISTS (SELECT 1 FROM account_roles ar JOIN roles r ON r.id = ar.role_id
                  WHERE ar.account_id = a AND r.name = 'owner'), 'T08: a refused erasure removed the owner role';
  PERFORM aegis_erase_person(p, pg_temp.pe_v('a_olive'));
  ASSERT (SELECT status FROM accounts WHERE id = a) = 'deleted', 'T08: an owner could not erase another owner';
  RAISE NOTICE 'T08 passed (an owner''s person is erased only by an owner)';
END $$;

ROLLBACK;
