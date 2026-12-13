-- Integration test: person groups on the core tables (groups, group_members,
-- group_rules), the built-in All staff group, asset groups, and the KB
-- audience by group.
--
-- Run via: scripts/test-db.sh groups
--
--   T01  a dynamic rule on department_id adds the matching people and removes
--        them when they stop matching; location_id "is under" follows the tree
--   T02  removing a member is a hard DELETE and an audit row holding the
--        removed row (group_member.remove)
--   T03  All staff: every staff person who is not deleted; a guest (contact
--        with no company) and a contact at a company never; a soft-deleted
--        staff person drops out; nothing is stored in group_members
--   T04  All staff cannot be deleted or given members by hand
--   T05  RESTRICT: a person in a group cannot be deleted; a group a
--        delegation rule names cannot be deleted
--   T06  deleting a group removes each member with an audit row, then writes
--        group.delete
--   T07  KB: a private article for All staff is found by staff, not by a
--        guest; "authenticated" articles are unchanged
--   T08  asset groups: a dynamic rule adds assets, removal is audited
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE FUNCTION pg_temp.t_person(p_org uuid, p_first text, p_type text DEFAULT 'staff', p_company uuid DEFAULT NULL,
                                 p_dept uuid DEFAULT NULL, p_loc uuid DEFAULT NULL)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO people (organization_id, person_type, company_id, first_name, email, department_id, location_id)
  VALUES (p_org, p_type, p_company, p_first, lower(p_first) || '@groups.test', p_dept, p_loc) RETURNING id $$;
CREATE FUNCTION pg_temp.t_account(p_person uuid)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO accounts (organization_id, person_id, email, status)
  SELECT organization_id, id, email, 'active' FROM people WHERE id = p_person RETURNING id $$;
CREATE FUNCTION pg_temp.t_members(p_group uuid) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT COALESCE(array_agg(x ORDER BY x), '{}') FROM aegis_group_person_ids(p_group) x $$;

CREATE TEMP TABLE gr_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM gr_fx WHERE k = p_k $$;

-- The SQLSTATE condition a statement raises, or 'ok'.
CREATE FUNCTION pg_temp.outcome(p_sql text) RETURNS text LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN 'ok';
EXCEPTION
  WHEN foreign_key_violation THEN RETURN 'foreign_key_violation';
  WHEN restrict_violation THEN RETURN 'restrict_violation';
  WHEN check_violation THEN RETURN 'check_violation';
END $$;

DO $$
DECLARE
  o uuid; dept_a uuid; dept_b uuid; city uuid; site uuid; co uuid; actor uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('groups test org') RETURNING id INTO o;
  INSERT INTO departments (organization_id, name) VALUES (o, 'Engineering') RETURNING id INTO dept_a;
  INSERT INTO departments (organization_id, name) VALUES (o, 'Sales') RETURNING id INTO dept_b;
  INSERT INTO locations (organization_id, name, type) VALUES (o, 'Lagos', 'city') RETURNING id INTO city;
  INSERT INTO locations (organization_id, parent_id, name, type) VALUES (o, city, 'Lagos office', 'site') RETURNING id INTO site;
  INSERT INTO companies (organization_id, name, company_type) VALUES (o, 'Customer Co', 'customer') RETURNING id INTO co;

  INSERT INTO gr_fx VALUES
    ('org', o), ('dept_a', dept_a), ('dept_b', dept_b), ('city', city), ('site', site), ('co', co),
    ('ada',   pg_temp.t_person(o, 'Ada',   'staff', NULL, dept_a, site)),
    ('ben',   pg_temp.t_person(o, 'Ben',   'staff', NULL, dept_a)),
    ('cal',   pg_temp.t_person(o, 'Cal',   'staff', NULL, dept_b)),
    ('guest', pg_temp.t_person(o, 'Guest', 'contact')),
    ('cust',  pg_temp.t_person(o, 'Cust',  'contact', co));
  actor := pg_temp.t_account(pg_temp.v('ada'));
  INSERT INTO gr_fx VALUES ('actor', actor), ('guest_acct', pg_temp.t_account(pg_temp.v('guest'))),
                           ('cal_acct', pg_temp.t_account(pg_temp.v('cal')));
  INSERT INTO gr_fx VALUES ('all_staff', aegis_ensure_builtin_groups(o));
END $$;

-- T01: dynamic rules -------------------------------------------------------
DO $$
DECLARE g uuid; r record;
BEGIN
  INSERT INTO groups (organization_id, name, membership_type) VALUES (pg_temp.v('org'), 'Engineers', 'dynamic') RETURNING id INTO g;
  INSERT INTO gr_fx VALUES ('engineers', g);
  INSERT INTO group_rules (group_id, field, operator, value) VALUES (g, 'department_id', 'equals', pg_temp.v('dept_a')::text);

  SELECT * INTO r FROM aegis_evaluate_group(g, pg_temp.v('actor'));
  ASSERT r.added = 2 AND r.removed = 0, format('T01: first evaluation %s', r);
  ASSERT pg_temp.t_members(g) = (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[pg_temp.v('ada'), pg_temp.v('ben')]) x),
    'T01: the department rule did not add exactly Ada and Ben';
  ASSERT (SELECT bool_and(membership_source = 'dynamic' AND rule_matched_at IS NOT NULL) FROM group_members WHERE group_id = g),
    'T01: rule members are not marked dynamic';

  -- Ben moves to Sales: the next evaluation removes him.
  UPDATE people SET department_id = pg_temp.v('dept_b') WHERE id = pg_temp.v('ben');
  SELECT * INTO r FROM aegis_evaluate_group(g, pg_temp.v('actor'));
  ASSERT r.added = 0 AND r.removed = 1, format('T01: second evaluation %s', r);
  ASSERT pg_temp.t_members(g) = ARRAY[pg_temp.v('ada')], 'T01: Ben was not removed when he left the department';
  ASSERT (SELECT last_evaluated_at IS NOT NULL FROM groups WHERE id = g), 'T01: last_evaluated_at not set';

  -- "is under" a city matches a person at a site in that city; 'and' with the
  -- department rule keeps Ada only, 'or' adds Cal.
  INSERT INTO group_rules (group_id, field, operator, value, sort_order) VALUES (g, 'location_id', 'is_under', pg_temp.v('city')::text, 1);
  PERFORM aegis_evaluate_group(g, pg_temp.v('actor'));
  ASSERT pg_temp.t_members(g) = ARRAY[pg_temp.v('ada')], 'T01: and-logic of department and location';
  UPDATE groups SET rule_logic = 'or' WHERE id = g;
  UPDATE group_rules SET value = pg_temp.v('dept_b')::text WHERE group_id = g AND field = 'department_id';
  PERFORM aegis_evaluate_group(g, pg_temp.v('actor'));
  ASSERT pg_temp.t_members(g) = (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[pg_temp.v('ada'), pg_temp.v('ben'), pg_temp.v('cal')]) x),
    'T01: or-logic (Sales, or at the Lagos site) is not Ada, Ben and Cal';

  -- A rule on a column that is not a rule field is skipped, not executed.
  DELETE FROM group_rules WHERE group_id = g;
  INSERT INTO group_rules (group_id, field, operator, value) VALUES (g, 'erased_by', 'is_empty', NULL);
  PERFORM aegis_evaluate_group(g, pg_temp.v('actor'));
  ASSERT pg_temp.t_members(g) = '{}', 'T01: an unknown rule field matched people';
  RAISE NOTICE 'T01 PASS';
END $$;

-- T02: removal is a hard delete plus an audit row ---------------------------
DO $$
DECLARE g uuid; v_member group_members%ROWTYPE; a audit_logs%ROWTYPE;
BEGIN
  INSERT INTO groups (organization_id, name) VALUES (pg_temp.v('org'), 'Hand picked') RETURNING id INTO g;
  INSERT INTO gr_fx VALUES ('picked', g);
  ASSERT aegis_add_group_member(g, pg_temp.v('cal'), pg_temp.v('actor')), 'T02: add returned false';
  ASSERT NOT aegis_add_group_member(g, pg_temp.v('cal'), pg_temp.v('actor')), 'T02: a second add returned true';
  ASSERT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'group_member.add' AND target_id = g::text), 'T02: add not audited';
  SELECT * INTO v_member FROM group_members WHERE group_id = g AND person_id = pg_temp.v('cal');

  ASSERT aegis_remove_group_member(g, pg_temp.v('cal'), pg_temp.v('actor'), 'left the project'), 'T02: remove returned false';
  ASSERT NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = g), 'T02: the member row is still there';
  SELECT * INTO a FROM audit_logs WHERE action = 'group_member.remove' AND target_id = g::text ORDER BY chain_seq DESC LIMIT 1;
  ASSERT a.id IS NOT NULL, 'T02: removal not audited';
  ASSERT a.changes_before ->> 'id' = v_member.id::text AND a.changes_before ->> 'person_id' = pg_temp.v('cal')::text,
    format('T02: the audit row does not hold the removed row: %s', a.changes_before);
  ASSERT a.actor_id = pg_temp.v('actor') AND a.actor_type = 'account' AND a.target_type = 'group', 'T02: audit actor or target';
  ASSERT a.changes_after ->> 'reason' = 'left the project', 'T02: reason not recorded';
  ASSERT NOT aegis_remove_group_member(g, pg_temp.v('cal'), pg_temp.v('actor')), 'T02: removing a non-member returned true';

  -- A deleted person, or one of another organization, cannot be added.
  DECLARE other_org uuid; outsider uuid; gone uuid;
  BEGIN
    INSERT INTO organizations (name) VALUES ('groups other org') RETURNING id INTO other_org;
    outsider := pg_temp.t_person(other_org, 'Outsider');
    gone := pg_temp.t_person(pg_temp.v('org'), 'Gone');
    UPDATE people SET deleted_at = now() WHERE id = gone;
    ASSERT pg_temp.outcome(format('SELECT aegis_add_group_member(%L, %L, NULL)', g, outsider)) = 'check_violation',
      'T02: a person of another organization was added';
    ASSERT pg_temp.outcome(format('SELECT aegis_add_group_member(%L, %L, NULL)', g, gone)) = 'check_violation',
      'T02: a deleted person was added';
  END;
  RAISE NOTICE 'T02 PASS';
END $$;

-- T03: All staff -----------------------------------------------------------
DO $$
DECLARE s uuid := pg_temp.v('all_staff');
BEGIN
  ASSERT aegis_ensure_builtin_groups(pg_temp.v('org')) = s, 'T03: a second ensure made another group';
  ASSERT (SELECT is_system AND name = 'All staff' FROM groups WHERE id = s), 'T03: not a system group named All staff';
  ASSERT pg_temp.t_members(s) = (SELECT array_agg(x ORDER BY x) FROM unnest(ARRAY[pg_temp.v('ada'), pg_temp.v('ben'), pg_temp.v('cal')]) x),
    'T03: All staff is not exactly the staff people';
  ASSERT NOT (pg_temp.v('guest') = ANY (aegis_person_group_ids(pg_temp.v('guest')))), 'T03: unreachable';
  ASSERT NOT (s = ANY (aegis_person_group_ids(pg_temp.v('guest')))), 'T03: a guest is in All staff';
  ASSERT NOT (s = ANY (aegis_person_group_ids(pg_temp.v('cust')))), 'T03: a customer contact is in All staff';
  ASSERT s = ANY (aegis_person_group_ids(pg_temp.v('ben'))), 'T03: Ben is not in All staff';

  -- Kept current: a new staff person is in at once, a soft-deleted one is out.
  INSERT INTO gr_fx VALUES ('dee', pg_temp.t_person(pg_temp.v('org'), 'Dee'));
  ASSERT s = ANY (aegis_person_group_ids(pg_temp.v('dee'))), 'T03: a new staff person is not in All staff';
  UPDATE people SET deleted_at = now() WHERE id = pg_temp.v('dee');
  ASSERT NOT (s = ANY (aegis_person_group_ids(pg_temp.v('dee')))), 'T03: a deleted person is still in All staff';
  ASSERT NOT (pg_temp.v('dee') = ANY (pg_temp.t_members(s))), 'T03: a deleted person is listed in All staff';
  ASSERT NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = s), 'T03: All staff members were stored';

  -- Evaluating it changes nothing and stores nothing.
  PERFORM aegis_evaluate_group(s, pg_temp.v('actor'));
  ASSERT NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = s), 'T03: evaluation stored members';
  RAISE NOTICE 'T03 PASS';
END $$;

-- T04: All staff cannot be deleted or edited by hand --------------------------
DO $$
DECLARE s uuid := pg_temp.v('all_staff');
BEGIN
  ASSERT pg_temp.outcome(format('DELETE FROM groups WHERE id = %L', s)) = 'foreign_key_violation',
    'T04: DELETE FROM groups removed All staff';
  ASSERT pg_temp.outcome(format('SELECT aegis_delete_group(%L, %L)', s, pg_temp.v('actor'))) = 'restrict_violation',
    'T04: aegis_delete_group removed All staff';
  ASSERT pg_temp.outcome(format('SELECT aegis_add_group_member(%L, %L, %L)', s, pg_temp.v('guest'), pg_temp.v('actor'))) = 'check_violation',
    'T04: a guest was added to All staff by hand';
  ASSERT EXISTS (SELECT 1 FROM groups WHERE id = s), 'T04: All staff is gone';
  RAISE NOTICE 'T04 PASS';
END $$;

-- T05: RESTRICT ----------------------------------------------------------------
DO $$
DECLARE g uuid := pg_temp.v('picked'); lone uuid;
BEGIN
  lone := pg_temp.t_person(pg_temp.v('org'), 'Lone');
  PERFORM aegis_add_group_member(g, lone, pg_temp.v('actor'));
  ASSERT pg_temp.outcome(format('DELETE FROM people WHERE id = %L', lone)) = 'foreign_key_violation',
    'T05: a person in a group was deleted';
  INSERT INTO delegation_rules (organization_id, name, delegator_type, action, target_scope, target_group_id)
  VALUES (pg_temp.v('org'), 'Approve for picked', 'role', 'approve', 'group_members', g);
  ASSERT pg_temp.outcome(format('SELECT aegis_delete_group(%L, %L)', g, pg_temp.v('actor'))) = 'foreign_key_violation',
    'T05: a group a delegation rule names was deleted';
  DELETE FROM delegation_rules WHERE target_group_id = g;
  RAISE NOTICE 'T05 PASS';
END $$;

-- T06: deleting a group audits each member, then the group -------------------
DO $$
DECLARE g uuid := pg_temp.v('picked'); n_before int; n_after int;
BEGIN
  PERFORM aegis_add_group_member(g, pg_temp.v('ben'), pg_temp.v('actor'));
  SELECT count(*) INTO n_before FROM audit_logs WHERE action = 'group_member.remove' AND target_id = g::text;
  ASSERT aegis_delete_group(g, pg_temp.v('actor')), 'T06: delete returned false';
  SELECT count(*) INTO n_after FROM audit_logs WHERE action = 'group_member.remove' AND target_id = g::text;
  ASSERT n_after - n_before = 2, format('T06: %s member removals audited, expected 2', n_after - n_before);
  ASSERT EXISTS (SELECT 1 FROM audit_logs WHERE action = 'group.delete' AND target_id = g::text AND changes_before ->> 'name' = 'Hand picked'),
    'T06: group.delete not audited';
  ASSERT NOT EXISTS (SELECT 1 FROM groups WHERE id = g), 'T06: the group is still there';
  RAISE NOTICE 'T06 PASS';
END $$;

-- T07: KB audience -----------------------------------------------------------
DO $$
DECLARE o uuid := pg_temp.v('org'); n int;
BEGIN
  INSERT INTO kb_articles (organization_id, title, slug, content, content_plain, status, visibility, visible_to_groups) VALUES
    (o, 'Staff handbook', 'grtest-staff', 'x', 'x', 'published', 'private', ARRAY[pg_temp.v('all_staff')]);
  INSERT INTO kb_articles (organization_id, title, slug, content, content_plain, status, visibility) VALUES
    (o, 'Signed-in guide', 'grtest-signed-in', 'x', 'x', 'published', 'authenticated');

  -- Staff, by account only and by person only.
  SELECT count(*) INTO n FROM search_kb_articles_for_user(o, NULL, pg_temp.v('cal_acct'), NULL, NULL, 50) WHERE slug = 'grtest-staff';
  ASSERT n = 1, 'T07: staff (account) does not see the All staff article';
  SELECT count(*) INTO n FROM search_kb_articles_for_user(o, NULL, NULL, pg_temp.v('ben'), NULL, 50) WHERE slug = 'grtest-staff';
  ASSERT n = 1, 'T07: staff (person) does not see the All staff article';
  -- A guest: not the staff article, still the signed-in one.
  SELECT count(*) INTO n FROM search_kb_articles_for_user(o, NULL, pg_temp.v('guest_acct'), pg_temp.v('guest'), NULL, 50) WHERE slug = 'grtest-staff';
  ASSERT n = 0, 'T07: a guest sees the All staff article';
  SELECT count(*) INTO n FROM search_kb_articles_for_user(o, NULL, pg_temp.v('guest_acct'), pg_temp.v('guest'), NULL, 50) WHERE slug = 'grtest-signed-in';
  ASSERT n = 1, 'T07: a guest no longer sees a signed-in article';
  SELECT count(*) INTO n FROM search_kb_articles_for_user(o, NULL, NULL, pg_temp.v('cust'), NULL, 50) WHERE slug = 'grtest-staff';
  ASSERT n = 0, 'T07: a customer contact sees the All staff article';
  -- Anonymous: neither.
  SELECT count(*) INTO n FROM search_kb_articles_for_user(o, NULL, NULL, NULL, NULL, 50) WHERE slug LIKE 'grtest-%';
  ASSERT n = 0, 'T07: an anonymous reader sees a group or signed-in article';
  RAISE NOTICE 'T07 PASS';
END $$;

-- T08: asset groups ----------------------------------------------------------
DO $$
DECLARE o uuid := pg_temp.v('org'); g uuid; a1 uuid; a2 uuid; r record; aud audit_logs%ROWTYPE;
BEGIN
  INSERT INTO assets (organization_id, name, status) VALUES (o, 'Laptop 1', 'active') RETURNING id INTO a1;
  INSERT INTO assets (organization_id, name, status) VALUES (o, 'Laptop 2', 'retired') RETURNING id INTO a2;
  INSERT INTO aegis_asset_groups (organization_id, name, membership_type) VALUES (o, 'Active laptops', 'dynamic') RETURNING id INTO g;
  INSERT INTO aegis_asset_group_rules (group_id, field, operator, value) VALUES (g, 'status', 'equals', 'active');
  SELECT * INTO r FROM aegis_evaluate_asset_group(g, pg_temp.v('actor'));
  ASSERT r.added = 1 AND (SELECT array_agg(asset_id) FROM aegis_asset_group_members WHERE group_id = g) = ARRAY[a1],
    format('T08: evaluation %s', r);
  UPDATE assets SET status = 'retired' WHERE id = a1;
  SELECT * INTO r FROM aegis_evaluate_asset_group(g, pg_temp.v('actor'));
  ASSERT r.removed = 1 AND NOT EXISTS (SELECT 1 FROM aegis_asset_group_members WHERE group_id = g), format('T08: removal %s', r);
  SELECT * INTO aud FROM audit_logs WHERE action = 'asset_group_member.remove' AND target_id = g::text ORDER BY chain_seq DESC LIMIT 1;
  ASSERT aud.changes_before ->> 'asset_id' = a1::text, 'T08: asset removal not audited with the removed row';
  RAISE NOTICE 'T08 PASS';
END $$;

ROLLBACK;
