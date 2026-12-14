-- Integration test: the license sync rule (shared vocabulary, Licences).
--
-- A sync is a transaction that sets aegis.sync_source to its integration's
-- name; anything else is a person (source 'manual').
--
--   T01  defaults: a license gets seat_unit 'seat' and source 'manual', a seat
--        link source 'manual'; a person cannot add a row or link with a sync's
--        source, nor a manual license with last_synced_at
--   T02  a sync adds licenses and seat links only with its own source
--   T03  a sync cannot change or remove a manual license
--   T04  a sync cannot change or remove a manual seat link, and so cannot
--        remove its own license while a person gave a seat on it
--   T05  a sync cannot touch another sync's rows
--   T06  a sync changes its own license's filled fields, never what a person
--        enters (cost, currency, billing period, renewal, notes, service)
--   T07  a person cannot change the fields a sync fills, but can enter the
--        rest; source never changes
--   T08  a sync removes its own seat links and its own license
--   T09  a bad sync source name is refused
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE TEMP TABLE ls_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.ls_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM ls_fx WHERE k = p_k $$;

-- Counts refusals by the sync rule (insufficient_privilege) of one statement.
CREATE FUNCTION pg_temp.refused(p_sql text) RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN false;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN true;
END $$;

DO $$
DECLARE o uuid; s uuid; s2 uuid; p1 uuid; p2 uuid; lm uuid;
BEGIN
  INSERT INTO organizations (name) VALUES ('sync rule test') RETURNING id INTO o;
  INSERT INTO people (organization_id, person_type, first_name) VALUES (o, 'staff', 'Ada') RETURNING id INTO p1;
  INSERT INTO people (organization_id, person_type, first_name) VALUES (o, 'staff', 'Grace') RETURNING id INTO p2;
  INSERT INTO services (organization_id, name) VALUES (o, 'Office') RETURNING id INTO s;
  INSERT INTO services (organization_id, name) VALUES (o, 'Other') RETURNING id INTO s2;
  INSERT INTO licenses (organization_id, service_id, name, cost, seat_count) VALUES (o, s, 'Entered by hand', 12.50, 5)
    RETURNING id INTO lm;
  INSERT INTO ls_fx VALUES ('org', o), ('s', s), ('s2', s2), ('p1', p1), ('p2', p2), ('lm', lm);
END $$;

-- ===========================================================================
-- T01: defaults, and a person cannot claim a sync's source
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.ls_v('org'); l record; v_link uuid;
BEGIN
  SELECT * INTO l FROM licenses WHERE id = pg_temp.ls_v('lm');
  ASSERT l.seat_unit = 'seat', format('T01: seat_unit default is %s', l.seat_unit);
  ASSERT l.source = 'manual', format('T01: source default is %s', l.source);
  ASSERT l.external_id IS NULL AND l.last_synced_at IS NULL, 'T01: a manual license has sync fields';

  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
    VALUES (o, 'contact', pg_temp.ls_v('p1'), 'license', pg_temp.ls_v('lm'), 'license_holder') RETURNING id INTO v_link;
  ASSERT (SELECT source FROM item_links WHERE id = v_link) = 'manual', 'T01: a seat link is not manual by default';

  ASSERT pg_temp.refused(format(
    $q$INSERT INTO licenses (organization_id, service_id, name, source) VALUES (%L, %L, 'Claimed', 'google_workspace')$q$,
    o, pg_temp.ls_v('s'))), 'T01: a person added a license with a sync source';
  ASSERT pg_temp.refused(format(
    $q$INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role, source)
       VALUES (%L, 'contact', %L, 'license', %L, 'license_holder', 'google_workspace')$q$,
    o, pg_temp.ls_v('p2'), pg_temp.ls_v('lm'))), 'T01: a person added a seat link with a sync source';

  BEGIN
    INSERT INTO licenses (organization_id, service_id, name, last_synced_at) VALUES (o, pg_temp.ls_v('s'), 'Synced?', now());
    RAISE EXCEPTION 'T01: a manual license took last_synced_at';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  -- A source only on seat links.
  BEGIN
    PERFORM set_config('aegis.sync_source', 'google_workspace', true);
    INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role, source)
      VALUES (o, 'contact', pg_temp.ls_v('p2'), 'service', pg_temp.ls_v('s'), 'owner', 'google_workspace');
    RAISE EXCEPTION 'T01: a non-seat link took a sync source';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM set_config('aegis.sync_source', '', true);
  RAISE NOTICE 'T01 passed (defaults; a person cannot claim a sync source)';
END $$;

-- ===========================================================================
-- T02: a sync adds rows and seat links of its own source only
-- ===========================================================================
SET LOCAL aegis.sync_source = 'google_workspace';
DO $$
DECLARE o uuid := pg_temp.ls_v('org'); lg uuid; v_link uuid;
BEGIN
  ASSERT pg_temp.refused(format(
    $q$INSERT INTO licenses (organization_id, service_id, name) VALUES (%L, %L, 'Default source')$q$,
    o, pg_temp.ls_v('s'))), 'T02: a sync added a manual license';
  ASSERT pg_temp.refused(format(
    $q$INSERT INTO licenses (organization_id, service_id, name, source) VALUES (%L, %L, 'Other', 'microsoft_365')$q$,
    o, pg_temp.ls_v('s'))), 'T02: a sync added another sync''s license';

  INSERT INTO licenses (organization_id, service_id, name, seat_limit, seat_count, seat_unit, source, external_id, last_synced_at)
    VALUES (o, pg_temp.ls_v('s'), 'Business Starter', 'fixed', 10, 'seat', 'google_workspace', '1010020027', now())
    RETURNING id INTO lg;
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role, source)
    VALUES (o, 'contact', pg_temp.ls_v('p2'), 'license', lg, 'license_holder', 'google_workspace') RETURNING id INTO v_link;
  ASSERT pg_temp.refused(format(
    $q$INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
       VALUES (%L, 'contact', %L, 'license', %L, 'license_holder')$q$,
    o, pg_temp.ls_v('p1'), lg)), 'T02: a sync gave a manual seat';
  INSERT INTO ls_fx VALUES ('lg', lg), ('gl', v_link);
  RAISE NOTICE 'T02 passed (a sync adds only its own rows)';
END $$;

-- ===========================================================================
-- T03 + T04: a sync never changes or removes what a person entered
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.ls_v('org'); lm uuid := pg_temp.ls_v('lm'); lg uuid := pg_temp.ls_v('lg');
BEGIN
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET seat_count = 99 WHERE id = %L$q$, lm)),
    'T03: a sync changed a manual license';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET last_synced_at = now() WHERE id = %L$q$, lm)),
    'T03: a sync touched a manual license';
  ASSERT pg_temp.refused(format($q$DELETE FROM licenses WHERE id = %L$q$, lm)),
    'T03: a sync removed a manual license';
  ASSERT (SELECT seat_count FROM licenses WHERE id = lm) = 5, 'T03: the manual license changed';

  -- The person's seat on the manual license.
  ASSERT pg_temp.refused(format(
    $q$DELETE FROM item_links WHERE b_id = %L AND role = 'license_holder' AND a_id = %L$q$, lm, pg_temp.ls_v('p1'))),
    'T04: a sync removed a manual seat link';
  ASSERT pg_temp.refused(format(
    $q$UPDATE item_links SET note = 'synced' WHERE b_id = %L AND a_id = %L$q$, lm, pg_temp.ls_v('p1'))),
    'T04: a sync changed a manual seat link';
  ASSERT (SELECT count(*) FROM item_links WHERE b_id = lm) = 1, 'T04: the manual seat link is gone';
END $$;

-- A person gives a seat on the synced license by hand.
SET LOCAL aegis.sync_source = '';
INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role)
  VALUES (pg_temp.ls_v('org'), 'contact', pg_temp.ls_v('p1'), 'license', pg_temp.ls_v('lg'), 'license_holder');
SET LOCAL aegis.sync_source = 'google_workspace';
DO $$
DECLARE lg uuid := pg_temp.ls_v('lg');
BEGIN
  ASSERT pg_temp.refused(format(
    $q$DELETE FROM item_links WHERE b_id = %L AND a_id = %L$q$, lg, pg_temp.ls_v('p1'))),
    'T04: a sync removed a seat a person gave on its license';
  -- Removing its own license would take the person's seat with it: refused.
  ASSERT pg_temp.refused(format($q$DELETE FROM licenses WHERE id = %L$q$, lg)),
    'T04: a sync removed its license and a seat a person gave';
  ASSERT (SELECT count(*) FROM item_links WHERE b_id = lg) = 2, 'T04: seats on the synced license changed';
  RAISE NOTICE 'T03 + T04 passed (a sync never changes what a person entered)';
END $$;

-- ===========================================================================
-- T05: another sync's rows are not its own
-- ===========================================================================
SET LOCAL aegis.sync_source = 'microsoft_365';
DO $$
DECLARE lg uuid := pg_temp.ls_v('lg');
BEGIN
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET seat_count = 3 WHERE id = %L$q$, lg)),
    'T05: one sync changed another''s license';
  ASSERT pg_temp.refused(format($q$DELETE FROM item_links WHERE id = %L$q$, pg_temp.ls_v('gl'))),
    'T05: one sync removed another''s seat link';
  RAISE NOTICE 'T05 passed (one sync cannot touch another''s rows)';
END $$;

-- ===========================================================================
-- T06: a sync changes its own filled fields, never a person's
-- ===========================================================================
SET LOCAL aegis.sync_source = 'google_workspace';
DO $$
DECLARE lg uuid := pg_temp.ls_v('lg');
BEGIN
  UPDATE licenses SET seat_count = 12, name = 'Business Starter (annual)', last_synced_at = now() WHERE id = lg;
  ASSERT (SELECT seat_count FROM licenses WHERE id = lg) = 12, 'T06: the sync could not change its seat count';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET cost = 6 WHERE id = %L$q$, lg)), 'T06: a sync set the cost';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET currency_code = 'USD' WHERE id = %L$q$, lg)), 'T06: a sync set the currency';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET billing_period = 'year' WHERE id = %L$q$, lg)), 'T06: a sync set the billing period';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET renews_on = '2027-01-01' WHERE id = %L$q$, lg)), 'T06: a sync set the renewal';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET notes = 'x' WHERE id = %L$q$, lg)), 'T06: a sync set the notes';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET service_id = %L WHERE id = %L$q$, pg_temp.ls_v('s2'), lg)),
    'T06: a sync moved the license to another service';
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET source = 'manual' WHERE id = %L$q$, lg)), 'T06: a sync changed the source';
  RAISE NOTICE 'T06 passed (a sync keeps to its own fields)';
END $$;

-- ===========================================================================
-- T07: a person enters cost and notes on a synced license, not its filled fields
-- ===========================================================================
SET LOCAL aegis.sync_source = '';
DO $$
DECLARE lg uuid := pg_temp.ls_v('lg'); f text;
BEGIN
  UPDATE licenses SET cost = 6, currency_code = 'USD', billing_period = 'month', renews_on = '2027-01-01', notes = 'Paid by card'
   WHERE id = lg;
  FOREACH f IN ARRAY ARRAY['name = ''Renamed''', 'seat_count = 1', 'seat_limit = ''unlimited'', seat_count = NULL',
                           'seat_unit = ''device''', 'is_active = false', 'external_id = ''x''', 'last_synced_at = NULL',
                           'source = ''manual'''] LOOP
    ASSERT pg_temp.refused(format('UPDATE licenses SET %s WHERE id = %L', f, lg)),
      format('T07: a person changed a sync-filled field (%s)', f);
  END LOOP;
  -- And a person's own license: source stays manual.
  ASSERT pg_temp.refused(format($q$UPDATE licenses SET source = 'google_workspace' WHERE id = %L$q$, pg_temp.ls_v('lm'))),
    'T07: a person changed a manual license''s source';
  UPDATE licenses SET seat_unit = 'device', seat_count = 6 WHERE id = pg_temp.ls_v('lm');
  RAISE NOTICE 'T07 passed (a person keeps to their own fields)';
END $$;

-- ===========================================================================
-- T08: a sync removes its own seat links and license
-- ===========================================================================
-- The person takes back the seat they gave by hand (a person may).
DELETE FROM item_links WHERE b_id = pg_temp.ls_v('lg') AND a_id = pg_temp.ls_v('p1');
SET LOCAL aegis.sync_source = 'google_workspace';
DO $$
DECLARE lg uuid := pg_temp.ls_v('lg');
BEGIN
  DELETE FROM licenses WHERE id = lg;
  ASSERT NOT EXISTS (SELECT 1 FROM licenses WHERE id = lg), 'T08: the sync could not remove its license';
  ASSERT NOT EXISTS (SELECT 1 FROM item_links WHERE b_id = lg), 'T08: its seat links stayed';
  ASSERT EXISTS (SELECT 1 FROM licenses WHERE id = pg_temp.ls_v('lm')), 'T08: the manual license went too';
  RAISE NOTICE 'T08 passed (a sync removes what it created)';
END $$;

-- ===========================================================================
-- T09: the sync source is an integration name
-- ===========================================================================
SET LOCAL aegis.sync_source = 'Not A Name!';
DO $$
BEGIN
  BEGIN
    UPDATE licenses SET notes = 'x' WHERE id = pg_temp.ls_v('lm');
    RAISE EXCEPTION 'T09: a bad sync source was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  RAISE NOTICE 'T09 passed (bad sync source refused)';
END $$;

ROLLBACK;
