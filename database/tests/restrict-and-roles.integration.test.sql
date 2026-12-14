-- Integration test: identity rows are never hard-deleted from under history,
-- and roles decide ticket access.
--
-- Run via: apps/aegis/scripts/test-db.sh restrict-and-roles
--
--   T01  DELETE of a person a ticket names fails (RESTRICT)
--   T02  DELETE of a company a contact belongs to fails (RESTRICT)
--   T03  DELETE of an account a ticket names as creator or assignee fails
--   T04  every foreign key to organizations, people, accounts and companies
--        is RESTRICT / NO ACTION (none SET NULL or CASCADE)
--   T05  a role's ticket_access (core roles.ticket_access; NULL reads own) drives
--        aegis_account_ticket_access and aegis_account_can_triage:
--        admin:full -> can triage; 'all' -> can triage; 'team' -> cannot
--   T06  only an active owner or admin grants a role; nobody grants
--        themselves; only an owner grants owner
--
-- Each check says what change would make it fail.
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

CREATE TEMP TABLE rr_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.rr_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM rr_fx WHERE k = p_k $$;

-- Runs a statement and returns the constraint that refused it with
-- foreign_key_violation, or what happened instead.
CREATE FUNCTION pg_temp.rr_fk_refusal(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_constraint text;
BEGIN
  EXECUTE p_sql;
  RETURN 'no error';
EXCEPTION WHEN foreign_key_violation THEN
  GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
  RETURN v_constraint;
END $$;

-- Runs a role grant and returns the SQLSTATE name it raised, or 'granted'.
CREATE FUNCTION pg_temp.rr_grant_outcome(p_account uuid, p_role text, p_by uuid) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.t_grant(p_account, p_role, p_by);
  RETURN 'granted';
EXCEPTION
  WHEN insufficient_privilege THEN RETURN 'insufficient_privilege';
  WHEN check_violation THEN RETURN 'check_violation';
END $$;

DO $$
DECLARE
  o uuid; co uuid; tkt uuid;
  p_owner uuid; p_adam uuid; p_dana uuid; p_tom uuid; p_mo uuid; p_tess uuid; p_cleo uuid; p_walk uuid;
  a_owner uuid; a_adam uuid; a_dana uuid; a_tom uuid; a_mo uuid; a_tess uuid; a_maker uuid; a_fixer uuid;
  r_desk uuid; r_squad uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('restrict and roles test org') RETURNING id INTO o;
  INSERT INTO companies (organization_id, name, company_type) VALUES (o, 'RR Customer', 'customer') RETURNING id INTO co;

  p_owner := pg_temp.t_person(o, 'Olive', 'olive@rr.example');
  p_adam  := pg_temp.t_person(o, 'Adam',  'adam@rr.example');
  p_dana  := pg_temp.t_person(o, 'Dana',  'dana@rr.example');
  p_tom   := pg_temp.t_person(o, 'Tom',   'tom@rr.example');
  p_mo    := pg_temp.t_person(o, 'Mo',    'mo@rr.example');
  p_tess  := pg_temp.t_person(o, 'Tess',  'tess@rr.example');
  a_owner := pg_temp.t_account(p_owner, 'olive@rr.example');
  a_adam  := pg_temp.t_account(p_adam,  'adam@rr.example');
  a_dana  := pg_temp.t_account(p_dana,  'dana@rr.example');
  a_tom   := pg_temp.t_account(p_tom,   'tom@rr.example');
  a_mo    := pg_temp.t_account(p_mo,    'mo@rr.example');
  a_tess  := pg_temp.t_account(p_tess,  'tess@rr.example');
  -- Two accounts with no roles, named only by a ticket.
  a_maker := pg_temp.t_account(pg_temp.t_person(o, 'Maker', 'maker@rr.example'), 'maker@rr.example');
  a_fixer := pg_temp.t_account(pg_temp.t_person(o, 'Fixer', 'fixer@rr.example'), 'fixer@rr.example');

  -- Cleo: a contact at the customer, named by a ticket. Walk: a contact with
  -- no history at all.
  p_cleo := pg_temp.t_person(o, 'Cleo', 'cleo@rr.example', 'contact', co);
  p_walk := pg_temp.t_person(o, 'Walk', 'walk@rr.example', 'contact', co);
  INSERT INTO tickets (organization_id, subject, contact_id, created_by, assigned_to)
    VALUES (o, 'RR ticket', p_cleo, a_maker, a_fixer) RETURNING id INTO tkt;

  -- Roles: the built-in admin holds admin:full (as setup seeds it); Desk sees
  -- all tickets; Squad sees its team's.
  INSERT INTO role_permissions (role_id, permission)
    SELECT id, 'admin:full' FROM roles WHERE organization_id = o AND name = 'admin';
  INSERT INTO roles (organization_id, name) VALUES (o, 'RR Desk') RETURNING id INTO r_desk;
  INSERT INTO roles (organization_id, name) VALUES (o, 'RR Squad') RETURNING id INTO r_squad;
  UPDATE roles SET ticket_access = 'all' WHERE id = r_desk;
  UPDATE roles SET ticket_access = 'team' WHERE id = r_squad;

  PERFORM pg_temp.t_grant(a_owner, 'owner', NULL);      -- the bootstrap owner
  PERFORM pg_temp.t_grant(a_adam,  'admin', a_owner);
  PERFORM pg_temp.t_grant(a_dana,  'RR Desk', a_owner);
  PERFORM pg_temp.t_grant(a_tom,   'RR Squad', a_owner);
  PERFORM pg_temp.t_grant(a_mo,    'member', a_owner);
  PERFORM pg_temp.t_grant(a_tess,  'technician', a_owner);

  INSERT INTO rr_fx VALUES
    ('org', o), ('co', co), ('ticket', tkt), ('p_cleo', p_cleo), ('p_walk', p_walk),
    ('a_owner', a_owner), ('a_adam', a_adam), ('a_dana', a_dana), ('a_tom', a_tom), ('a_mo', a_mo),
    ('a_tess', a_tess), ('a_maker', a_maker), ('a_fixer', a_fixer), ('r_desk', r_desk);
END $$;

-- ===========================================================================
-- T01: a person a ticket names cannot be deleted.
--      Fails if fk_tickets_contact becomes SET NULL / CASCADE.
-- ===========================================================================
DO $$
DECLARE v text;
BEGIN
  v := pg_temp.rr_fk_refusal(format('DELETE FROM people WHERE id = %L', pg_temp.rr_v('p_cleo')));
  ASSERT v = 'fk_tickets_contact', format('T01: deleting a person a ticket names gave %s', v);
  ASSERT (SELECT contact_id FROM tickets WHERE id = pg_temp.rr_v('ticket')) = pg_temp.rr_v('p_cleo'), 'T01: the ticket lost its contact';
  RAISE NOTICE 'T01 passed (a person named by a ticket is not deleted)';
END $$;

-- ===========================================================================
-- T02: a company a contact belongs to cannot be deleted.
--      Fails if people_company_id_fkey becomes SET NULL / CASCADE.
-- ===========================================================================
DO $$
DECLARE v text;
BEGIN
  v := pg_temp.rr_fk_refusal(format('DELETE FROM companies WHERE id = %L', pg_temp.rr_v('co')));
  ASSERT v = 'people_company_id_fkey', format('T02: deleting a company a contact belongs to gave %s', v);
  ASSERT (SELECT company_id FROM people WHERE id = pg_temp.rr_v('p_walk')) = pg_temp.rr_v('co'), 'T02: the contact lost its company';
  RAISE NOTICE 'T02 passed (a company with contacts is not deleted)';
END $$;

-- ===========================================================================
-- T03: an account a ticket names cannot be deleted, as creator or assignee.
--      The two accounts hold no roles, so the ticket is what refuses.
--      Fails if tickets_created_by_fkey / tickets_assigned_to_fkey become
--      SET NULL / CASCADE.
-- ===========================================================================
DO $$
DECLARE v text;
BEGIN
  v := pg_temp.rr_fk_refusal(format('DELETE FROM accounts WHERE id = %L', pg_temp.rr_v('a_maker')));
  ASSERT v = 'tickets_created_by_fkey', format('T03: deleting a ticket''s creator gave %s', v);
  v := pg_temp.rr_fk_refusal(format('DELETE FROM accounts WHERE id = %L', pg_temp.rr_v('a_fixer')));
  ASSERT v = 'tickets_assigned_to_fkey', format('T03: deleting a ticket''s assignee gave %s', v);
  ASSERT (SELECT (created_by, assigned_to) FROM tickets WHERE id = pg_temp.rr_v('ticket'))
       = ROW(pg_temp.rr_v('a_maker'), pg_temp.rr_v('a_fixer')), 'T03: the ticket lost its creator or assignee';
  RAISE NOTICE 'T03 passed (accounts named by a ticket are not deleted)';
END $$;

-- ===========================================================================
-- T04: the ratchet. No foreign key to an identity table orphans or deletes
--      history. Fails as soon as one is added with ON DELETE SET NULL,
--      SET DEFAULT or CASCADE.
-- ===========================================================================
DO $$
DECLARE v_bad text; v_n int;
BEGIN
  SELECT string_agg(format('%s.%s (%s)', conrelid::regclass, conname, confdeltype), ', '), count(*)
    INTO v_bad, v_n
    FROM pg_constraint
   WHERE contype = 'f'
     AND confrelid IN ('organizations'::regclass, 'people'::regclass, 'accounts'::regclass, 'companies'::regclass)
     AND confdeltype NOT IN ('r', 'a');
  ASSERT v_n = 0, format('T04: foreign keys to identity tables that are not RESTRICT / NO ACTION: %s', v_bad);
  RAISE NOTICE 'T04 passed (every foreign key to an identity table is RESTRICT / NO ACTION)';
END $$;

-- ===========================================================================
-- T05: ticket access comes from the role setting.
--      Fails if aegis_account_ticket_access stops reading roles.ticket_access
--      (Dana and Tom would read 'own'), or aegis_account_can_triage stops
--      honouring admin:full (Adam) or 'all' (Dana), or starts letting 'team'
--      triage (Tom).
-- ===========================================================================
DO $$
DECLARE
  adam uuid := pg_temp.rr_v('a_adam'); dana uuid := pg_temp.rr_v('a_dana');
  tom uuid := pg_temp.rr_v('a_tom'); mo uuid := pg_temp.rr_v('a_mo');
BEGIN
  ASSERT 'admin:full' = ANY (aegis_account_permissions(adam)), 'T05: the admin does not hold admin:full';
  ASSERT aegis_account_can_triage(adam), 'T05: admin:full does not triage';

  ASSERT aegis_account_ticket_access(dana) = 'all', format('T05: Desk reads %s, not all', aegis_account_ticket_access(dana));
  ASSERT aegis_account_can_triage(dana), 'T05: ticket_access all does not triage';

  ASSERT aegis_account_ticket_access(tom) = 'team', format('T05: Squad reads %s, not team', aegis_account_ticket_access(tom));
  ASSERT NOT aegis_account_can_triage(tom), 'T05: ticket_access team triages';

  ASSERT aegis_account_ticket_access(mo) = 'own', format('T05: a role with no ticket_access (NULL) reads %s, not own', aegis_account_ticket_access(mo));
  ASSERT NOT aegis_account_can_triage(mo), 'T05: a member triages';

  -- The widest of an account's roles wins.
  PERFORM pg_temp.t_grant(tom, 'RR Desk', pg_temp.rr_v('a_owner'));
  ASSERT aegis_account_ticket_access(tom) = 'all', 'T05: team + all did not read all';
  ASSERT aegis_account_can_triage(tom), 'T05: team + all does not triage';

  -- Changing the role's setting changes everyone holding it.
  UPDATE roles SET ticket_access = 'team' WHERE id = pg_temp.rr_v('r_desk');
  ASSERT aegis_account_ticket_access(dana) = 'team', 'T05: the role setting change did not reach Dana';
  ASSERT NOT aegis_account_can_triage(dana), 'T05: Dana still triages after Desk became team';
  RAISE NOTICE 'T05 passed (ticket access and triage follow the role setting)';
END $$;

-- ===========================================================================
-- T06: who may grant a role. Fails if account_roles_check_grant (core) stops
--      refusing a non-admin granter, an admin granting owner, or a second
--      grant without granted_by; or if account_roles_not_self_granted goes.
-- ===========================================================================
DO $$
DECLARE v text;
BEGIN
  -- A technician and a member cannot grant anything.
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_mo'), 'technician', pg_temp.rr_v('a_tess'));
  ASSERT v = 'insufficient_privilege', format('T06: a technician granting a role gave %s', v);
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_tess'), 'reader', pg_temp.rr_v('a_mo'));
  ASSERT v = 'insufficient_privilege', format('T06: a member granting a role gave %s', v);
  -- Nor can the Desk role (ticket access all) make its holder an administrator.
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_mo'), 'admin', pg_temp.rr_v('a_dana'));
  ASSERT v = 'insufficient_privilege', format('T06: a non-admin granting admin gave %s', v);
  -- An admin grants, but not owner, and not to themselves.
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_mo'), 'reader', pg_temp.rr_v('a_adam'));
  ASSERT v = 'granted', format('T06: an admin granting reader gave %s', v);
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_mo'), 'owner', pg_temp.rr_v('a_adam'));
  ASSERT v = 'insufficient_privilege', format('T06: an admin granting owner gave %s', v);
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_adam'), 'technician', pg_temp.rr_v('a_adam'));
  ASSERT v = 'check_violation', format('T06: an admin granting themselves gave %s', v);
  -- Only the first owner is granted without a granter.
  v := pg_temp.rr_grant_outcome(pg_temp.rr_v('a_mo'), 'owner', NULL);
  ASSERT v = 'insufficient_privilege', format('T06: a second grant without granted_by gave %s', v);
  ASSERT NOT EXISTS (SELECT 1 FROM account_roles ar JOIN roles r ON r.id = ar.role_id
                      WHERE ar.account_id = pg_temp.rr_v('a_mo') AND r.name IN ('technician', 'admin', 'owner')),
    'T06: a refused grant was stored';
  RAISE NOTICE 'T06 passed (only an owner or admin grants; never themselves; owner only by an owner)';
END $$;

ROLLBACK;
