-- Integration test: migration 111 (services model) moving real data.
--
-- Runs against a database built up to migration 110 (NOT 111): CI builds a
-- second database for it. Loads data in the old shape, runs 111, checks that
-- nothing was lost or stored twice, then runs 111 again and checks that the
-- replay changes nothing.
--
--   T01  applications grouped into services by name: vendor, request
--        handling, cost and license type carried over
--   T02  software: same name joins the service, other names become services
--        with an application; vendor text matched to a company or kept in notes
--   T03  links to software now point at the service; application owners are
--        service owners (one per service, the rest owners)
--   T04  legacy tables with rows kept as *_legacy_backup, empty ones dropped;
--        an onboarding task's old service kept in a backup and cleared
--   T05  replay: a second run changes nothing
--
-- Self-sufficient: creates its own organization. Wrapped in BEGIN/ROLLBACK.

\set ON_ERROR_STOP on
\set VERBOSITY terse

BEGIN;

CREATE TEMP TABLE sm_fx (k text PRIMARY KEY, v uuid);
CREATE FUNCTION pg_temp.sm_v(p_k text) RETURNS uuid LANGUAGE sql AS $$ SELECT v FROM sm_fx WHERE k = p_k $$;

DO $$
DECLARE
  o uuid; ms uuid; acme uuid; alice uuid; bob uuid; carol uuid; u uuid; asset uuid;
  a_outlook uuid; a_outlook2 uuid; a_teams uuid;
  sw_teams uuid; sw_photo uuid; sw_zoom uuid;
  old_svc uuid; req uuid; task uuid;
BEGIN
  ASSERT to_regclass('public.software') IS NOT NULL, 'setup: this test needs a database at migration 110';
  INSERT INTO organizations (name) VALUES ('services model test') RETURNING id INTO o;
  INSERT INTO companies (organization_id, name, type) VALUES (o, 'Microsoft', 'vendor') RETURNING id INTO ms;
  INSERT INTO companies (organization_id, name, type) VALUES (o, 'Acme', 'vendor') RETURNING id INTO acme;
  INSERT INTO contacts (organization_id, first_name) VALUES (o, 'Alice') RETURNING id INTO alice;
  INSERT INTO contacts (organization_id, first_name) VALUES (o, 'Bob') RETURNING id INTO bob;
  INSERT INTO contacts (organization_id, first_name) VALUES (o, 'Carol') RETURNING id INTO carol;
  INSERT INTO users (organization_id, email, contact_id) VALUES (o, 'sm-admin@example.test', alice) RETURNING id INTO u;
  INSERT INTO assets (organization_id, name) VALUES (o, 'Design laptop') RETURNING id INTO asset;

  -- Two applications with the same name in different case: one service.
  INSERT INTO applications (organization_id, name, vendor_id, cost_per_license, license_type, request_handling, created_at)
    VALUES (o, 'Outlook', ms, 12.50, 'E3', 'it_only', now() - interval '2 days') RETURNING id INTO a_outlook;
  INSERT INTO applications (organization_id, name, cost_per_license, license_type, created_at)
    VALUES (o, 'OUTLOOK', 6, 'E3', now() - interval '1 day') RETURNING id INTO a_outlook2;
  INSERT INTO applications (organization_id, name) VALUES (o, 'Teams') RETURNING id INTO a_teams;

  INSERT INTO software (organization_id, name, version, vendor, type, license_type, notes)
    VALUES (o, 'Teams', '1.0', 'Microsoft', 'desktop', 'per user', 'installed by image') RETURNING id INTO sw_teams;
  INSERT INTO software (organization_id, name, version, vendor) VALUES (o, 'Photoshop', '2026', 'Adobe') RETURNING id INTO sw_photo;
  INSERT INTO software (organization_id, name, vendor) VALUES (o, 'Zoom', 'acme') RETURNING id INTO sw_zoom;

  -- Links to software, both sides of the canonical order.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'asset', asset, 'software', sw_photo, 'installed');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id) VALUES (o, 'contact', carol, 'software', sw_teams);

  -- Application owners: two on the Outlook service, one on Teams.
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'application', a_outlook, 'contact', alice, 'application_owner');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'application', a_outlook2, 'contact', bob, 'application_owner');
  INSERT INTO item_links (organization_id, a_type, a_id, b_type, b_id, role) VALUES (o, 'application', a_teams, 'contact', carol, 'application_owner');

  -- The old (billing-shaped) services table and its satellites.
  INSERT INTO services (organization_id, name, price) VALUES (o, 'Old hosting', 99) RETURNING id INTO old_svc;
  INSERT INTO user_service_access (contact_id, service_id) VALUES (alice, old_svc);
  INSERT INTO service_owners (service_id, contact_id, role_type) VALUES (old_svc, bob, 'owner');
  INSERT INTO saas_services (organization_id, name, vendor) VALUES (o, 'Old SaaS', 'Someone');
  INSERT INTO onboarding_requests (organization_id, start_date, initiated_by) VALUES (o, current_date, u) RETURNING id INTO req;
  INSERT INTO onboarding_tasks (onboarding_request_id, task_type, task_name, service_id)
    VALUES (req, 'access', 'Give hosting access', old_svc) RETURNING id INTO task;

  INSERT INTO sm_fx VALUES ('org', o), ('ms', ms), ('acme', acme), ('alice', alice), ('bob', bob), ('carol', carol),
    ('asset', asset), ('a_outlook', a_outlook), ('a_outlook2', a_outlook2), ('a_teams', a_teams),
    ('sw_teams', sw_teams), ('sw_photo', sw_photo), ('sw_zoom', sw_zoom), ('old_svc', old_svc), ('task', task);

  RAISE NOTICE 'before 111: % application(s), % software, % old service(s), % user_service_access, % service_owners, % saas_services, % software link(s), % application_owner link(s)',
    (SELECT count(*) FROM applications WHERE organization_id = o),
    (SELECT count(*) FROM software WHERE organization_id = o),
    (SELECT count(*) FROM services WHERE organization_id = o),
    (SELECT count(*) FROM user_service_access),
    (SELECT count(*) FROM service_owners),
    (SELECT count(*) FROM saas_services WHERE organization_id = o),
    (SELECT count(*) FROM item_links WHERE organization_id = o AND 'software' IN (a_type, b_type)),
    (SELECT count(*) FROM item_links WHERE organization_id = o AND role = 'application_owner');
END $$;

\set item_links_outer_txn 1
\ir ../migrations/111_services_model.sql
\unset item_links_outer_txn

-- The counts after the first run, compared with the replay in T05.
CREATE TEMP TABLE sm_after AS
SELECT 'services' AS what, count(*) AS n FROM services WHERE organization_id = pg_temp.sm_v('org')
UNION ALL SELECT 'applications', count(*) FROM applications WHERE organization_id = pg_temp.sm_v('org')
UNION ALL SELECT 'licenses', count(*) FROM service_licenses WHERE organization_id = pg_temp.sm_v('org')
UNION ALL SELECT 'links', count(*) FROM item_links WHERE organization_id = pg_temp.sm_v('org')
UNION ALL SELECT 'software_backup', count(*) FROM software_legacy_backup
UNION ALL SELECT 'services_backup', count(*) FROM services_legacy_backup
UNION ALL SELECT 'audit', count(*) FROM audit_log WHERE action = 'services_model_migrated' AND organization_id = pg_temp.sm_v('org');

DO $$
DECLARE r record; v text := '';
BEGIN
  FOR r IN SELECT * FROM sm_after ORDER BY what LOOP v := v || format('%s=%s ', r.what, r.n); END LOOP;
  RAISE NOTICE 'after 111: %', v;
END $$;

-- ===========================================================================
-- T01: applications grouped into services
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sm_v('org'); s record; v_n int;
BEGIN
  SELECT * INTO s FROM services WHERE organization_id = o AND lower(name) = 'outlook';
  ASSERT s.id IS NOT NULL, 'T01: no Outlook service';
  ASSERT s.name = 'Outlook', format('T01: the oldest application names the service, got %s', s.name);
  ASSERT s.vendor_id = pg_temp.sm_v('ms'), 'T01: the application vendor was not carried over';
  ASSERT s.request_handling = 'it_only', format('T01: request handling %s, expected it_only', s.request_handling);
  ASSERT (SELECT count(*) FROM applications WHERE service_id = s.id) = 2, 'T01: both Outlook applications belong to the service';

  SELECT count(*) INTO v_n FROM service_licenses WHERE service_id = s.id;
  ASSERT v_n = 2, format('T01: expected 2 licenses on Outlook, found %s', v_n);
  ASSERT EXISTS (SELECT 1 FROM service_licenses WHERE service_id = s.id AND cost = 12.50 AND name = 'E3'),
    'T01: the 12.50 E3 license is missing';
  ASSERT EXISTS (SELECT 1 FROM service_licenses WHERE service_id = s.id AND cost = 6 AND name LIKE 'E3 (%'),
    'T01: the second E3 license is missing or not told apart';

  ASSERT NOT EXISTS (SELECT 1 FROM service_licenses l JOIN services sv ON sv.id = l.service_id
                      WHERE sv.organization_id = o AND lower(sv.name) = 'teams'),
    'T01: an application with no cost got a license';
  ASSERT NOT EXISTS (SELECT 1 FROM applications WHERE service_id IS NULL), 'T01: an application has no service';
  ASSERT NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'applications'
                      AND column_name IN ('request_handling', 'vendor_id', 'cost_per_license', 'license_type')),
    'T01: an old application column is still there';
  RAISE NOTICE 'T01 passed (applications grouped into services, costs into licenses)';
END $$;

-- ===========================================================================
-- T02: software became services and applications
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sm_v('org'); s record;
BEGIN
  -- Same name: joins the Teams service, which already has its application.
  SELECT * INTO s FROM services WHERE organization_id = o AND lower(name) = 'teams';
  ASSERT s.vendor_id = pg_temp.sm_v('ms'), 'T02: the software vendor text did not match the Microsoft company';
  ASSERT s.notes LIKE '%1.0%' AND s.notes LIKE '%per user%' AND s.notes LIKE '%installed by image%',
    format('T02: the Teams software details are not in the notes: %s', s.notes);
  ASSERT (SELECT count(*) FROM applications WHERE service_id = s.id) = 1, 'T02: Teams got a second application';

  -- Other names: a new service with one application each.
  SELECT * INTO s FROM services WHERE organization_id = o AND name = 'Photoshop';
  ASSERT s.id IS NOT NULL, 'T02: no Photoshop service';
  ASSERT s.vendor_id IS NULL AND s.notes LIKE '%Vendor: Adobe%', 'T02: an unmatched vendor was not kept in the notes';
  ASSERT (SELECT count(*) FROM applications WHERE service_id = s.id AND name = 'Photoshop') = 1, 'T02: Photoshop has no application';

  SELECT * INTO s FROM services WHERE organization_id = o AND name = 'Zoom';
  ASSERT s.vendor_id = pg_temp.sm_v('acme'), 'T02: vendor text matched without regard to case failed';

  ASSERT (SELECT count(*) FROM software_legacy_backup WHERE converted_to_service_id IS NOT NULL) = 3,
    'T02: every software row should name the service it became';
  RAISE NOTICE 'T02 passed (software became services)';
END $$;

-- ===========================================================================
-- T03: links and owners
-- ===========================================================================
DO $$
DECLARE o uuid := pg_temp.sm_v('org'); v_outlook uuid; v_teams uuid; v_photo uuid;
BEGIN
  SELECT id INTO v_outlook FROM services WHERE organization_id = o AND name = 'Outlook';
  SELECT id INTO v_teams FROM services WHERE organization_id = o AND name = 'Teams';
  SELECT id INTO v_photo FROM services WHERE organization_id = o AND name = 'Photoshop';

  ASSERT NOT EXISTS (SELECT 1 FROM item_links WHERE 'software' IN (a_type, b_type)), 'T03: a software link is left';
  ASSERT EXISTS (SELECT 1 FROM item_links WHERE a_type = 'asset' AND a_id = pg_temp.sm_v('asset')
                  AND b_type = 'service' AND b_id = v_photo AND role = 'installed'),
    'T03: the asset link to Photoshop did not move to the service';
  ASSERT EXISTS (SELECT 1 FROM item_links WHERE a_type = 'contact' AND a_id = pg_temp.sm_v('carol')
                  AND b_type = 'service' AND b_id = v_teams AND role IS NULL),
    'T03: the contact link to Teams did not move to the service';

  ASSERT NOT EXISTS (SELECT 1 FROM item_links WHERE role = 'application_owner'), 'T03: an application_owner link is left';
  ASSERT EXISTS (SELECT 1 FROM item_links WHERE b_type = 'service' AND b_id = v_outlook AND role = 'service_owner'
                  AND a_id = pg_temp.sm_v('alice')), 'T03: the first application owner is not the service owner';
  ASSERT EXISTS (SELECT 1 FROM item_links WHERE b_type = 'service' AND b_id = v_outlook AND role = 'owner'
                  AND a_id = pg_temp.sm_v('bob')), 'T03: the second application owner is not an owner';
  ASSERT EXISTS (SELECT 1 FROM item_links WHERE b_type = 'service' AND b_id = v_teams AND role = 'service_owner'
                  AND a_id = pg_temp.sm_v('carol')), 'T03: the Teams owner is not its service owner';
  -- 111 drops the parking table when nothing was parked.
  ASSERT to_regclass('public.item_links_migration_unplaced') IS NULL, 'T03: a link could not be placed';
  RAISE NOTICE 'T03 passed (links and owners moved)';
END $$;

-- ===========================================================================
-- T04: legacy tables
-- ===========================================================================
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['software', 'saas_services', 'user_service_access', 'service_owners',
                           'asset_software', 'software_contacts', 'access_profile_items', 'bulk_access_operations'] LOOP
    ASSERT to_regclass('public.' || t) IS NULL, format('T04: %s is still there', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['software', 'saas_services', 'user_service_access', 'service_owners', 'services'] LOOP
    ASSERT to_regclass('public.' || t || '_legacy_backup') IS NOT NULL, format('T04: %s rows were not kept', t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['asset_software', 'software_contacts', 'access_profile_items', 'bulk_access_operations'] LOOP
    ASSERT to_regclass('public.' || t || '_legacy_backup') IS NULL, format('T04: empty %s got a backup', t);
  END LOOP;
  ASSERT (SELECT count(*) FROM services_legacy_backup WHERE name = 'Old hosting') = 1, 'T04: the old service row is lost';
  ASSERT (SELECT count(*) FROM user_service_access_legacy_backup) = 1, 'T04: the access row is lost';

  ASSERT (SELECT service_id FROM onboarding_tasks WHERE id = pg_temp.sm_v('task')) IS NULL,
    'T04: the onboarding task still points at an old service';
  ASSERT (SELECT service_id FROM onboarding_tasks_service_legacy_backup WHERE onboarding_task_id = pg_temp.sm_v('task'))
       = pg_temp.sm_v('old_svc'), 'T04: the onboarding task''s old service was not kept';
  ASSERT EXISTS (SELECT 1 FROM audit_log WHERE action = 'services_model_migrated' AND organization_id = pg_temp.sm_v('org')),
    'T04: no audit row for the move';
  RAISE NOTICE 'T04 passed (legacy tables kept or dropped)';
END $$;

\set item_links_outer_txn 1
\ir ../migrations/111_services_model.sql
\unset item_links_outer_txn

-- ===========================================================================
-- T05: replay changes nothing
-- ===========================================================================
DO $$
DECLARE r record; v_n bigint;
BEGIN
  FOR r IN SELECT * FROM sm_after LOOP
    EXECUTE CASE r.what
      WHEN 'services' THEN 'SELECT count(*) FROM services WHERE organization_id = $1'
      WHEN 'applications' THEN 'SELECT count(*) FROM applications WHERE organization_id = $1'
      WHEN 'licenses' THEN 'SELECT count(*) FROM service_licenses WHERE organization_id = $1'
      WHEN 'links' THEN 'SELECT count(*) FROM item_links WHERE organization_id = $1'
      WHEN 'software_backup' THEN 'SELECT count(*) FROM software_legacy_backup WHERE $1 IS NOT NULL'
      WHEN 'services_backup' THEN 'SELECT count(*) FROM services_legacy_backup WHERE $1 IS NOT NULL'
      WHEN 'audit' THEN 'SELECT count(*) FROM audit_log WHERE action = ''services_model_migrated'' AND organization_id = $1'
    END INTO v_n USING pg_temp.sm_v('org');
    ASSERT v_n = r.n, format('T05: %s went from %s to %s on replay', r.what, r.n, v_n);
  END LOOP;
  RAISE NOTICE 'T05 passed (replay changes nothing)';
END $$;

ROLLBACK;
