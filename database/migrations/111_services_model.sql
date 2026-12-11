-- 111_services_model.sql
--
-- One model for what the organization uses and pays for:
--
--   Vendor (companies)
--   └── Service              internal or cloud; owner, experts, request handling
--       ├── Applications     what people ask for (applications.service_id)
--       └── Licenses         cost, seat count, renewal (service_licenses)
--           └── seats        a license_holder link from a contact to the license
--
-- Until now the same thing could live in `applications` (the only table the
-- application writes), `software`, and an older `services` subscription table
-- with its own access, owner and profile tables, which nothing writes. Rows
-- are kept, never stored twice:
--
-- 1. Legacy tables. user_service_access, service_owners, saas_services,
--    asset_software, software_contacts, access_profile_items,
--    bulk_access_operations and the old `services` table: a table holding rows
--    is renamed to <name>_legacy_backup (its foreign keys and triggers dropped,
--    its index names suffixed so they cannot clash, the data kept); an empty
--    one is dropped. onboarding_tasks.service_id pointed at the old services:
--    any value set is copied to onboarding_tasks_service_legacy_backup, the
--    column is cleared and its key points at the new services (ON DELETE SET
--    NULL: a task is not an identity).
--
-- 2. `services` (new) and `service_licenses`. A service: name (unique per
--    organization, case ignored), kind (cloud / internal), vendor (a company,
--    ON DELETE RESTRICT), request_handling (moved from applications, same
--    three values as 110), login URL, notes. A license: name (unique per
--    service, case ignored), cost, currency, billing period, seat count (NULL
--    when seats are not counted), renewal date.
--
-- 3. applications.service_id (NOT NULL, RESTRICT). Each application gets the
--    service of its name (one per organization and lower(name)), carrying its
--    description, vendor, request handling and active flag. An application's
--    cost_per_license / license_type becomes a license on that service. Then
--    applications.request_handling, vendor_id, cost_per_license and
--    license_type are dropped.
--
-- 4. Each `software` row joins the service of the same name or gets a new one
--    (its vendor matched to a company by name, otherwise written into the
--    service's notes with its version, type, license type and notes), plus an
--    application of that name when the service has none. software is then kept
--    as software_legacy_backup (with converted_to_service_id) or dropped when
--    empty.
--
-- 5. item_links: types `service` and `license`; every `software` link becomes
--    a `service` link to the new service (canonical order kept; a link that
--    would duplicate one already there, or join a service to itself, is parked
--    in item_links_migration_unplaced with the reason). `software` and
--    `system` leave the type list. People roles: owner and sme fit
--    application / asset / kb_article / service; `service_owner` (one per
--    service) and `license_holder` (many: the seats) are new. Every
--    application_owner link moves to a service_owner link on the application's
--    service; when that service already has one, the extra person becomes an
--    `owner` (nothing lost). The application_owner role is then gone.
--
-- 6. contact_deletion_impact() counted the old service_owners; it now counts
--    the person's service owner links. Database functions that only worked on
--    the retired tables and that nothing calls (generate_onboarding_tasks,
--    generate_offboarding_tasks and their _v2, clone_job_title) are dropped.
--
-- Every count is checked and the migration aborts if a row is missing. The
-- per-link audit trigger is off for the moves and on again in the same
-- transaction; one audit row per organization records the move, as 107-110
-- did. Wrapped in one transaction; the database tests set the psql variable
-- item_links_outer_txn so BEGIN / COMMIT here are skipped. Every step can run
-- again on a database that already has it.

\set ON_ERROR_STOP on

\if :{?item_links_outer_txn}
\else
BEGIN;
\endif

-- ---------------------------------------------------------------------------
-- 0. Helpers for this migration only.
-- ---------------------------------------------------------------------------

-- Retire a legacy table: dropped when empty, otherwise renamed to
-- <name>_legacy_backup with its keys and triggers dropped and its index names
-- suffixed. Foreign keys from other tables to it are dropped first (their rows
-- stay). Returns what happened.
CREATE OR REPLACE FUNCTION pg_temp.m111_retire(p_tbl text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE
  v_n      bigint;
  v_backup text := p_tbl || '_legacy_backup';
  r        record;
BEGIN
  IF to_regclass('public.' || p_tbl) IS NULL THEN RETURN 'absent'; END IF;

  FOR r IN SELECT con.conname, con.conrelid::regclass::text AS tbl
             FROM pg_constraint con
            WHERE con.contype = 'f'
              AND con.confrelid = ('public.' || p_tbl)::regclass
              AND con.conrelid <> con.confrelid LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;

  EXECUTE format('SELECT count(*) FROM public.%I', p_tbl) INTO v_n;
  IF v_n = 0 THEN
    EXECUTE format('DROP TABLE public.%I', p_tbl);
    RAISE NOTICE 'services 111: % was empty; dropped', p_tbl;
    RETURN 'dropped';
  END IF;

  IF to_regclass('public.' || v_backup) IS NOT NULL THEN
    RAISE EXCEPTION 'services 111: % holds % row(s) but % already exists', p_tbl, v_n, v_backup;
  END IF;
  FOR r IN SELECT conname FROM pg_constraint
            WHERE contype = 'f' AND conrelid = ('public.' || p_tbl)::regclass LOOP
    EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I', p_tbl, r.conname);
  END LOOP;
  FOR r IN SELECT tgname FROM pg_trigger
            WHERE tgrelid = ('public.' || p_tbl)::regclass AND NOT tgisinternal LOOP
    EXECUTE format('DROP TRIGGER %I ON public.%I', r.tgname, p_tbl);
  END LOOP;
  EXECUTE format('ALTER TABLE public.%I RENAME TO %I', p_tbl, v_backup);
  FOR r IN SELECT c.relname FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
            WHERE i.indrelid = ('public.' || v_backup)::regclass LOOP
    EXECUTE format('ALTER INDEX public.%I RENAME TO %I', r.relname, left(r.relname, 52) || '_legacy');
  END LOOP;
  EXECUTE format('COMMENT ON TABLE public.%I IS %L', v_backup,
    format('Rows of the retired %s table, kept whole by migration 111 (services model). Nothing reads or writes it.', p_tbl));
  RAISE NOTICE 'services 111: % held % row(s); renamed to %', p_tbl, v_n, v_backup;
  RETURN 'backed up';
END;
$$;

-- Dropped first: a test may run this file twice in one transaction.
DROP TABLE IF EXISTS pg_temp.m111_retired;
CREATE TEMP TABLE m111_retired (tbl text PRIMARY KEY, outcome text NOT NULL, row_count bigint) ON COMMIT DROP;

CREATE OR REPLACE FUNCTION pg_temp.m111_retire_logged(p_tbl text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_n bigint;
BEGIN
  IF to_regclass('public.' || p_tbl) IS NOT NULL THEN
    EXECUTE format('SELECT count(*) FROM public.%I', p_tbl) INTO v_n;
  END IF;
  INSERT INTO m111_retired VALUES (p_tbl, pg_temp.m111_retire(p_tbl), v_n)
    ON CONFLICT (tbl) DO UPDATE SET outcome = EXCLUDED.outcome, row_count = EXCLUDED.row_count;
END;
$$;

CREATE TABLE IF NOT EXISTS public.item_links_migration_unplaced (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    source_table text NOT NULL,
    source_row jsonb NOT NULL,
    reason text NOT NULL,
    migrated_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE public.item_links_migration_unplaced IS
  'Rows of the old link tables and columns that could not become an item_links row, kept whole with the reason (migrations 107-111). Dropped when empty.';

-- Counts per organization for the audit rows at the end.
DROP TABLE IF EXISTS pg_temp.m111_counts;
CREATE TEMP TABLE m111_counts (org_id uuid, what text, n bigint) ON COMMIT DROP;

-- ---------------------------------------------------------------------------
-- 1. Legacy tables, and the old services table.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_old_services boolean := to_regclass('public.services') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = 'public' AND table_name = 'services'
                       AND column_name = 'request_handling');
  v_tasks   bigint;
  v_copied  bigint;
  v_cleared bigint;
BEGIN
  -- Tables that hang off the old services and software tables first.
  PERFORM pg_temp.m111_retire_logged(t) FROM unnest(ARRAY[
    'access_profile_items', 'bulk_access_operations', 'service_owners', 'user_service_access',
    'saas_services', 'asset_software', 'software_contacts']) AS t;

  IF NOT v_old_services THEN
    RAISE NOTICE 'services 111: services is already the new table (replay); nothing to retire.';
    RETURN;
  END IF;

  -- onboarding_tasks.service_id: keep every value set, then clear it.
  SELECT count(*) INTO v_tasks FROM public.onboarding_tasks WHERE service_id IS NOT NULL;
  IF v_tasks > 0 THEN
    CREATE TABLE IF NOT EXISTS public.onboarding_tasks_service_legacy_backup (
      onboarding_task_id uuid PRIMARY KEY,
      service_id uuid NOT NULL,
      backed_up_at timestamp with time zone DEFAULT now() NOT NULL);
    COMMENT ON TABLE public.onboarding_tasks_service_legacy_backup IS
      'onboarding_tasks.service_id values that pointed at the retired services table (migration 111); services_legacy_backup holds those rows.';
    INSERT INTO public.onboarding_tasks_service_legacy_backup (onboarding_task_id, service_id)
    SELECT id, service_id FROM public.onboarding_tasks WHERE service_id IS NOT NULL
    ON CONFLICT (onboarding_task_id) DO NOTHING;
    GET DIAGNOSTICS v_copied = ROW_COUNT;
    UPDATE public.onboarding_tasks SET service_id = NULL WHERE service_id IS NOT NULL;
    GET DIAGNOSTICS v_cleared = ROW_COUNT;
    IF v_copied <> v_tasks OR v_cleared <> v_tasks THEN
      RAISE EXCEPTION 'services 111: % onboarding tasks named a service; copied %, cleared %', v_tasks, v_copied, v_cleared;
    END IF;
    RAISE NOTICE 'services 111: onboarding_tasks.service_id kept for % task(s) in onboarding_tasks_service_legacy_backup', v_tasks;
  END IF;

  PERFORM pg_temp.m111_retire_logged('services');
END $$;

-- ---------------------------------------------------------------------------
-- 2. services and service_licenses.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.services (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    name character varying(255) NOT NULL,
    description text,
    kind character varying(20),
    vendor_id uuid,
    request_handling character varying(20) DEFAULT 'owner_approves' NOT NULL,
    login_url text,
    notes text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT services_name_check CHECK (length(btrim(name)) > 0),
    CONSTRAINT services_kind_check CHECK (kind IS NULL OR kind IN ('cloud', 'internal')),
    CONSTRAINT services_request_handling_check
      CHECK (request_handling IN ('owner_approves', 'it_only', 'owner_handles')),
    -- For the composite keys below: a license or application belongs to a
    -- service of its own organization.
    CONSTRAINT services_id_organization_key UNIQUE (id, organization_id)
);
ALTER TABLE public.services DROP CONSTRAINT IF EXISTS services_vendor_id_fkey;
ALTER TABLE public.services ADD CONSTRAINT services_vendor_id_fkey
  FOREIGN KEY (vendor_id) REFERENCES public.companies(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS services_org_name_key ON public.services (organization_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_services_vendor ON public.services (vendor_id) WHERE vendor_id IS NOT NULL;

COMMENT ON TABLE public.services IS
  'What the organization uses: a cloud or internal service, with its applications and licenses (migration 111).';
COMMENT ON COLUMN public.services.request_handling IS
  'Who approves and who fulfils requests for the service''s applications: owner_approves (default), it_only, owner_handles. Moved from applications in migration 111.';
COMMENT ON COLUMN public.services.vendor_id IS
  'The company that provides the service; empty for an in-house service.';

CREATE TABLE IF NOT EXISTS public.service_licenses (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    service_id uuid NOT NULL,
    name character varying(255) NOT NULL,
    cost numeric(10,2),
    currency_code character varying(3),
    billing_period character varying(10),
    seat_count integer,
    renews_on date,
    notes text,
    is_active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT service_licenses_name_check CHECK (length(btrim(name)) > 0),
    CONSTRAINT service_licenses_cost_check CHECK (cost IS NULL OR cost >= 0),
    CONSTRAINT service_licenses_currency_check CHECK (currency_code IS NULL OR currency_code ~ '^[A-Z]{3}$'),
    CONSTRAINT service_licenses_billing_period_check
      CHECK (billing_period IS NULL OR billing_period IN ('month', 'year', 'once')),
    CONSTRAINT service_licenses_seat_count_check CHECK (seat_count IS NULL OR seat_count >= 0),
    CONSTRAINT service_licenses_service_fkey FOREIGN KEY (service_id, organization_id)
      REFERENCES public.services(id, organization_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS service_licenses_service_name_key
  ON public.service_licenses (service_id, lower(name));

COMMENT ON TABLE public.service_licenses IS
  'A license of a service: cost, seat count (NULL = seats not counted) and renewal. Who holds a seat is a license_holder link (migration 111).';

-- onboarding_tasks.service_id now names a new service.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'onboarding_tasks_service_id_fkey'
                   AND confrelid = 'public.services'::regclass) THEN
    ALTER TABLE public.onboarding_tasks DROP CONSTRAINT IF EXISTS onboarding_tasks_service_id_fkey;
    ALTER TABLE public.onboarding_tasks ADD CONSTRAINT onboarding_tasks_service_id_fkey
      FOREIGN KEY (service_id) REFERENCES public.services(id) ON DELETE SET NULL;
  END IF;
END $$;

-- Item types: the CHECKs are set again, with service and license and without
-- software and system, once the software links have moved (step 5).
ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_a_type_check;
ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_b_type_check;

-- 110's lookup with `service` and `license` branches; `software` goes.
CREATE OR REPLACE FUNCTION public.item_link_end_owner(
  p_type text, p_id uuid,
  OUT item_exists boolean, OUT org_id uuid, OUT company_id uuid)
LANGUAGE plpgsql STABLE AS $$
BEGIN
  CASE p_type
    WHEN 'asset' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.assets t WHERE t.id = p_id;
    WHEN 'credential' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.credentials t WHERE t.id = p_id;
    WHEN 'contact' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.contacts t WHERE t.id = p_id;
    WHEN 'document' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.documents t WHERE t.id = p_id;
    WHEN 'domain' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.domains t WHERE t.id = p_id;
    WHEN 'certificate' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.certificates t WHERE t.id = p_id;
    WHEN 'network' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.networks t WHERE t.id = p_id;
    WHEN 'location' THEN
      SELECT true, t.organization_id, t.company_id INTO item_exists, org_id, company_id
        FROM public.locations t WHERE t.id = p_id;
    -- No company column on these: they are the organization's own.
    WHEN 'application' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.applications t WHERE t.id = p_id;
    WHEN 'catalog_item' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.catalog_items t WHERE t.id = p_id;
    WHEN 'service' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.services t WHERE t.id = p_id;
    WHEN 'license' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.service_licenses t WHERE t.id = p_id;
    WHEN 'kb_article' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.kb_articles t WHERE t.id = p_id;
    WHEN 'ticket' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.tickets t WHERE t.id = p_id;
    WHEN 'recurring_ticket' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.recurring_tickets t WHERE t.id = p_id;
    WHEN 'project' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.projects t WHERE t.id = p_id;
    -- A company is its own client company.
    WHEN 'company' THEN
      SELECT true, t.organization_id, t.id INTO item_exists, org_id, company_id
        FROM public.companies t WHERE t.id = p_id;
    ELSE
      -- 'website' has no table yet (see 107).
      item_exists := false;
  END CASE;
  item_exists := COALESCE(item_exists, false);
END;
$$;

-- Same list as PEOPLE_ROLE_ITEM_TYPES in lib/item-types.ts; a test compares them.
-- application_owner is gone: its links move to service_owner in step 5.
CREATE OR REPLACE FUNCTION public.item_link_people_role_types(p_role text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_role
    WHEN 'owner' THEN ARRAY['application', 'asset', 'kb_article', 'service']
    WHEN 'sme' THEN ARRAY['application', 'asset', 'kb_article', 'service']
    WHEN 'site_contact' THEN ARRAY['location']
    WHEN 'service_owner' THEN ARRAY['service']
    WHEN 'license_holder' THEN ARRAY['license']
    WHEN 'catalog_item_owner' THEN ARRAY['catalog_item']
    WHEN 'vendor_contact' THEN ARRAY['company']
  END
$$;

-- One service owner per service ('contact' < 'service', so the service is the
-- b end).
CREATE UNIQUE INDEX IF NOT EXISTS item_links_one_service_owner
  ON public.item_links (organization_id, b_id)
  WHERE a_type = 'contact' AND b_type = 'service' AND role = 'service_owner';

-- Hard-deleting a service or a license removes its links.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.services'::regclass
                    AND tgname = 'trg_item_links_forget_services') THEN
    CREATE TRIGGER trg_item_links_forget_services
      AFTER DELETE ON public.services
      FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('service');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.service_licenses'::regclass
                    AND tgname = 'trg_item_links_forget_service_licenses') THEN
    CREATE TRIGGER trg_item_links_forget_service_licenses
      AFTER DELETE ON public.service_licenses
      FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('license');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. applications -> services and licenses.
-- ---------------------------------------------------------------------------

ALTER TABLE public.applications ADD COLUMN IF NOT EXISTS service_id uuid;

DO $$
DECLARE
  v_apps      bigint;
  v_services  bigint;
  v_linked    bigint;
  v_lic_src   bigint;
  v_licenses  bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'applications'
                    AND column_name = 'request_handling') THEN
    RAISE NOTICE 'services 111: applications already moved to services (replay).';
    RETURN;
  END IF;

  SELECT count(*) INTO v_apps FROM public.applications;

  -- One service per organization and lower(name). When applications whose
  -- names differ only in case disagree on a setting, the oldest one's wins and
  -- the others are written into the service's notes.
  CREATE TEMP TABLE m111_app_groups ON COMMIT DROP AS
  SELECT a.organization_id AS org_id, lower(a.name) AS lname,
         (array_agg(a.name ORDER BY a.created_at NULLS LAST, a.id))[1] AS name,
         (array_agg(a.description ORDER BY a.created_at NULLS LAST, a.id) FILTER (WHERE a.description IS NOT NULL))[1] AS description,
         (array_agg(a.vendor_id ORDER BY a.created_at NULLS LAST, a.id) FILTER (WHERE a.vendor_id IS NOT NULL))[1] AS vendor_id,
         (array_agg(a.request_handling ORDER BY a.created_at NULLS LAST, a.id))[1] AS request_handling,
         bool_or(COALESCE(a.is_active, true)) AS is_active,
         min(a.created_at) AS created_at,
         NULLIF(concat_ws(E'\n',
           CASE WHEN count(DISTINCT a.request_handling) > 1 THEN
             'Request handling differed between applications: ' ||
             string_agg(a.name || ' ' || a.request_handling, ', ' ORDER BY a.name) END,
           CASE WHEN count(DISTINCT a.vendor_id) > 1 THEN
             'Vendors differed between applications: ' ||
             string_agg(a.name || ' ' || COALESCE((SELECT c.name FROM public.companies c WHERE c.id = a.vendor_id), 'none'), ', ' ORDER BY a.name) END,
           CASE WHEN count(DISTINCT a.description) > 1 THEN
             'Descriptions differed between applications: ' ||
             string_agg(a.name || ': ' || a.description, '; ' ORDER BY a.name) FILTER (WHERE a.description IS NOT NULL) END
         ), '') AS notes
    FROM public.applications a
   WHERE a.service_id IS NULL
   GROUP BY a.organization_id, lower(a.name);

  INSERT INTO public.services (organization_id, name, description, vendor_id, request_handling, is_active, notes, created_at)
  SELECT g.org_id, g.name, g.description, g.vendor_id, g.request_handling, g.is_active, g.notes, COALESCE(g.created_at, now())
    FROM m111_app_groups g
   WHERE NOT EXISTS (SELECT 1 FROM public.services s WHERE s.organization_id = g.org_id AND lower(s.name) = g.lname);
  GET DIAGNOSTICS v_services = ROW_COUNT;

  UPDATE public.applications a SET service_id = s.id
    FROM public.services s
   WHERE a.service_id IS NULL AND s.organization_id = a.organization_id AND lower(s.name) = lower(a.name);
  GET DIAGNOSTICS v_linked = ROW_COUNT;

  IF EXISTS (SELECT 1 FROM public.applications WHERE service_id IS NULL) THEN
    RAISE EXCEPTION 'services 111: % application(s) got no service', (SELECT count(*) FROM public.applications WHERE service_id IS NULL);
  END IF;

  -- An application's cost / license type becomes a license on its service.
  -- Two applications of one service with the same license type each keep
  -- theirs: the second is named after its application.
  SELECT count(*) INTO v_lic_src FROM public.applications
   WHERE cost_per_license IS NOT NULL OR NULLIF(btrim(license_type), '') IS NOT NULL;

  INSERT INTO public.service_licenses (organization_id, service_id, name, cost, notes)
  SELECT x.organization_id, x.service_id,
         CASE WHEN x.rn = 1 THEN x.lname ELSE left(x.lname || ' (' || x.app_name || ')', 255) END,
         x.cost_per_license,
         'From the application ' || x.app_name || ' (migration 111).'
    FROM (
      SELECT a.organization_id, a.service_id, a.name AS app_name, a.cost_per_license,
             COALESCE(NULLIF(btrim(a.license_type), ''), 'Standard') AS lname,
             row_number() OVER (PARTITION BY a.service_id, lower(COALESCE(NULLIF(btrim(a.license_type), ''), 'Standard'))
                                ORDER BY a.created_at NULLS LAST, a.id) AS rn
        FROM public.applications a
       WHERE a.cost_per_license IS NOT NULL OR NULLIF(btrim(a.license_type), '') IS NOT NULL
    ) x;
  GET DIAGNOSTICS v_licenses = ROW_COUNT;

  IF v_linked <> v_apps OR v_licenses <> v_lic_src THEN
    RAISE EXCEPTION 'services 111: % applications, % given a service; % with a cost or license type, % licenses made',
      v_apps, v_linked, v_lic_src, v_licenses;
  END IF;
  RAISE NOTICE 'services 111: applications=% services_created=% licenses_created=%', v_apps, v_services, v_licenses;

  INSERT INTO m111_counts
  SELECT organization_id, 'applications', count(*) FROM public.applications GROUP BY organization_id
  UNION ALL
  SELECT g.org_id, 'services_from_applications', count(*) FROM m111_app_groups g GROUP BY g.org_id
  UNION ALL
  SELECT organization_id, 'licenses_from_applications', count(*) FROM public.service_licenses GROUP BY organization_id;
END $$;

-- ---------------------------------------------------------------------------
-- 4. software -> services; software links -> service links.
-- ---------------------------------------------------------------------------

ALTER TABLE public.item_links DISABLE TRIGGER trg_item_links_audit;

DO $$
DECLARE
  v_rows       bigint;
  v_new_svc    bigint;
  v_new_apps   bigint;
  v_mapped     bigint;
  v_links      bigint;
  v_retyped    bigint;
  v_parked     bigint;
  v_left       bigint;
BEGIN
  IF to_regclass('public.software') IS NULL THEN
    RAISE NOTICE 'services 111: software already converted (replay).';
    RETURN;
  END IF;
  SELECT count(*) INTO v_rows FROM public.software;

  -- Services for names no application had.
  INSERT INTO public.services (organization_id, name, created_at)
  SELECT DISTINCT ON (sw.organization_id, lower(sw.name)) sw.organization_id, sw.name, COALESCE(sw.created_at, now())
    FROM public.software sw
   WHERE NOT EXISTS (SELECT 1 FROM public.services s
                      WHERE s.organization_id = sw.organization_id AND lower(s.name) = lower(sw.name))
   ORDER BY sw.organization_id, lower(sw.name), sw.created_at NULLS LAST, sw.id;
  GET DIAGNOSTICS v_new_svc = ROW_COUNT;

  CREATE TEMP TABLE m111_sw ON COMMIT DROP AS
  SELECT sw.id AS software_id, sw.organization_id AS org_id, s.id AS service_id, sw.name,
         NULL::uuid AS vendor_company,
         sw.vendor, sw.version, sw.type, sw.license_type, sw.notes, sw.created_at
    FROM public.software sw
    JOIN public.services s ON s.organization_id = sw.organization_id AND lower(s.name) = lower(sw.name);
  -- The vendor: the one company of the organization with that name, if exactly one.
  UPDATE m111_sw m SET vendor_company = (
      SELECT (array_agg(c.id))[1] FROM public.companies c
       WHERE c.organization_id = m.org_id AND lower(c.name) = lower(btrim(m.vendor))
      HAVING count(*) = 1);

  SELECT count(*) INTO v_mapped FROM m111_sw;
  IF v_mapped <> v_rows THEN
    RAISE EXCEPTION 'services 111: % software rows, % matched to a service', v_rows, v_mapped;
  END IF;

  -- The vendor company, when the service has none yet and one row names it.
  UPDATE public.services s SET vendor_id = m.vendor_company
    FROM (SELECT DISTINCT ON (service_id) service_id, vendor_company FROM m111_sw
           WHERE vendor_company IS NOT NULL ORDER BY service_id, created_at NULLS LAST, software_id) m
   WHERE s.id = m.service_id AND s.vendor_id IS NULL;

  -- Everything else the row held goes into the service's notes.
  UPDATE public.services s SET notes = concat_ws(E'\n', s.notes, n.lines), updated_at = now()
    FROM (
      SELECT m.service_id, string_agg(
               'From the software record ' || m.name || ':' ||
               concat_ws(';',
                 CASE WHEN m.version IS NOT NULL THEN ' version ' || m.version END,
                 CASE WHEN m.type IS NOT NULL THEN ' type ' || m.type END,
                 CASE WHEN m.license_type IS NOT NULL THEN ' license type ' || m.license_type END,
                 CASE WHEN NULLIF(btrim(m.vendor), '') IS NOT NULL
                       AND (m.vendor_company IS NULL OR m.vendor_company IS DISTINCT FROM s2.vendor_id)
                      THEN ' Vendor: ' || m.vendor END,
                 CASE WHEN m.notes IS NOT NULL THEN ' notes: ' || m.notes END),
               E'\n' ORDER BY m.created_at NULLS LAST, m.software_id) AS lines
        FROM m111_sw m JOIN public.services s2 ON s2.id = m.service_id
       GROUP BY m.service_id
    ) n
   WHERE s.id = n.service_id;

  -- An application of the same name for a service that has none.
  INSERT INTO public.applications (organization_id, name, service_id, is_active)
  SELECT s.organization_id, left(s.name, 100), s.id, s.is_active
    FROM public.services s
   WHERE s.id IN (SELECT service_id FROM m111_sw)
     AND NOT EXISTS (SELECT 1 FROM public.applications a WHERE a.service_id = s.id);
  GET DIAGNOSTICS v_new_apps = ROW_COUNT;

  -- Links to software become links to its service. Same-type pairs are
  -- re-sorted; nothing sorts between 'service' and 'software', so the order
  -- against every other type stays.
  SELECT count(*) INTO v_links FROM public.item_links WHERE a_type = 'software' OR b_type = 'software';

  CREATE TEMP TABLE m111_links ON COMMIT DROP AS
  SELECT il.id, il.organization_id AS org_id, to_jsonb(il) AS source_row, il.role, il.created_at,
         CASE WHEN il.a_type = 'software' THEN 'service' ELSE il.a_type END AS na_type,
         CASE WHEN il.a_type = 'software' THEN ma.service_id ELSE il.a_id END AS na_id,
         CASE WHEN il.b_type = 'software' THEN 'service' ELSE il.b_type END AS nb_type,
         CASE WHEN il.b_type = 'software' THEN mb.service_id ELSE il.b_id END AS nb_id,
         NULL::text AS problem
    FROM public.item_links il
    LEFT JOIN m111_sw ma ON il.a_type = 'software' AND ma.software_id = il.a_id
    LEFT JOIN m111_sw mb ON il.b_type = 'software' AND mb.software_id = il.b_id
   WHERE il.a_type = 'software' OR il.b_type = 'software';

  UPDATE m111_links SET na_id = nb_id, nb_id = na_id
   WHERE na_type = nb_type AND na_id > nb_id;

  UPDATE m111_links SET problem = CASE
      WHEN na_id IS NULL OR nb_id IS NULL THEN 'the software it named no longer exists'
      WHEN na_type = nb_type AND na_id = nb_id THEN 'both ends became the same service'
      ELSE public.item_link_problem(org_id, na_type, na_id, nb_type, nb_id, role)
    END;
  -- A link that would repeat one already there, or another moved link.
  UPDATE m111_links m SET problem = 'the same link already exists on the service'
   WHERE m.problem IS NULL AND (
     EXISTS (SELECT 1 FROM public.item_links il
              WHERE il.organization_id = m.org_id AND il.a_type = m.na_type AND il.a_id = m.na_id
                AND il.b_type = m.nb_type AND il.b_id = m.nb_id AND COALESCE(il.role, '') = COALESCE(m.role, '')
                AND il.a_type <> 'software' AND il.b_type <> 'software')
     OR EXISTS (SELECT 1 FROM m111_links o
                 WHERE o.problem IS NULL AND o.org_id = m.org_id AND o.na_type = m.na_type AND o.na_id = m.na_id
                   AND o.nb_type = m.nb_type AND o.nb_id = m.nb_id AND COALESCE(o.role, '') = COALESCE(m.role, '')
                   AND (o.created_at, o.id) < (m.created_at, m.id)));

  INSERT INTO public.item_links_migration_unplaced (source_table, source_row, reason)
  SELECT 'item_links (software)', source_row, problem FROM m111_links WHERE problem IS NOT NULL;
  GET DIAGNOSTICS v_parked = ROW_COUNT;
  DELETE FROM public.item_links il USING m111_links m WHERE il.id = m.id AND m.problem IS NOT NULL;

  UPDATE public.item_links il
     SET a_type = m.na_type, a_id = m.na_id, b_type = m.nb_type, b_id = m.nb_id
    FROM m111_links m
   WHERE il.id = m.id AND m.problem IS NULL;
  GET DIAGNOSTICS v_retyped = ROW_COUNT;

  SELECT count(*) INTO v_left FROM public.item_links WHERE a_type = 'software' OR b_type = 'software';
  IF v_retyped + v_parked <> v_links OR v_left <> 0 THEN
    RAISE EXCEPTION 'services 111: % software links; % moved + % parked, % left', v_links, v_retyped, v_parked, v_left;
  END IF;
  RAISE NOTICE 'services 111: software rows=% new_services=% new_applications=% links=% moved=% parked=%',
    v_rows, v_new_svc, v_new_apps, v_links, v_retyped, v_parked;

  INSERT INTO m111_counts
  SELECT org_id, 'software_rows', count(*) FROM m111_sw GROUP BY org_id
  UNION ALL
  SELECT org_id, 'software_links_moved', count(*) FROM m111_links WHERE problem IS NULL GROUP BY org_id
  UNION ALL
  SELECT org_id, 'software_links_parked', count(*) FROM m111_links WHERE problem IS NOT NULL GROUP BY org_id;

  -- Keep which service each row became, then retire the table.
  IF v_rows > 0 THEN
    ALTER TABLE public.software ADD COLUMN converted_to_service_id uuid;
    UPDATE public.software sw SET converted_to_service_id = m.service_id FROM m111_sw m WHERE m.software_id = sw.id;
  END IF;
  PERFORM pg_temp.m111_retire_logged('software');
END $$;

-- ---------------------------------------------------------------------------
-- 5. application_owner -> service_owner (or owner).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_before    bigint;
  v_so        bigint;
  v_owner     bigint;
  v_skip      bigint;
  v_unplaced  bigint;
  v_deleted   bigint;
BEGIN
  SELECT count(*) INTO v_before FROM public.item_links
   WHERE a_type = 'application' AND b_type = 'contact' AND role = 'application_owner';
  IF v_before = 0 THEN
    RAISE NOTICE 'services 111: no application_owner links to move.';
    RETURN;
  END IF;

  CREATE TEMP TABLE m111_owners ON COMMIT DROP AS
  SELECT il.id, il.organization_id AS org_id, to_jsonb(il) AS source_row, il.b_id AS contact_id,
         a.service_id,
         row_number() OVER (PARTITION BY a.service_id ORDER BY a.created_at NULLS LAST, il.created_at, il.id) AS rn,
         (SELECT x.a_id FROM public.item_links x
           WHERE x.organization_id = il.organization_id AND x.a_type = 'contact' AND x.b_type = 'service'
             AND x.b_id = a.service_id AND x.role = 'service_owner') AS existing_so,
         NULL::uuid AS chosen_so, NULL::text AS outcome, NULL::text AS reason
    FROM public.item_links il
    JOIN public.applications a ON a.id = il.a_id
   WHERE il.a_type = 'application' AND il.b_type = 'contact' AND il.role = 'application_owner';

  IF (SELECT count(*) FROM m111_owners) <> v_before THEN
    RAISE EXCEPTION 'services 111: % application_owner links but % staged', v_before, (SELECT count(*) FROM m111_owners);
  END IF;

  -- The service owner: one already set, else the first application's owner.
  UPDATE m111_owners m SET chosen_so = COALESCE(m.existing_so, f.contact_id)
    FROM m111_owners f
   WHERE f.service_id = m.service_id AND f.rn = 1;
  UPDATE m111_owners SET outcome = CASE
      WHEN contact_id = chosen_so AND existing_so IS NULL AND rn = 1 THEN 'service_owner'
      WHEN contact_id = chosen_so THEN 'skip'
      ELSE 'owner'
    END;
  -- The same person as owner of two applications of one service: once.
  UPDATE m111_owners m SET outcome = 'skip'
   WHERE m.outcome = 'owner' AND (
     EXISTS (SELECT 1 FROM public.item_links x WHERE x.a_type = 'contact' AND x.a_id = m.contact_id
               AND x.b_type = 'service' AND x.b_id = m.service_id AND x.role = 'owner')
     OR EXISTS (SELECT 1 FROM m111_owners o WHERE o.outcome = 'owner' AND o.service_id = m.service_id
                  AND o.contact_id = m.contact_id AND o.rn < m.rn));
  UPDATE m111_owners SET reason = public.item_link_problem(org_id, 'contact', contact_id, 'service', service_id, outcome)
   WHERE outcome IN ('service_owner', 'owner');
  UPDATE m111_owners SET outcome = 'unplaced' WHERE reason IS NOT NULL;

  INSERT INTO public.item_links (organization_id, a_type, a_id, b_type, b_id, role)
  SELECT org_id, 'contact', contact_id, 'service', service_id, 'service_owner' FROM m111_owners WHERE outcome = 'service_owner';
  GET DIAGNOSTICS v_so = ROW_COUNT;
  INSERT INTO public.item_links (organization_id, a_type, a_id, b_type, b_id, role)
  SELECT org_id, 'contact', contact_id, 'service', service_id, 'owner' FROM m111_owners WHERE outcome = 'owner';
  GET DIAGNOSTICS v_owner = ROW_COUNT;
  INSERT INTO public.item_links_migration_unplaced (source_table, source_row, reason)
  SELECT 'item_links (application_owner)', source_row, reason FROM m111_owners WHERE outcome = 'unplaced';
  GET DIAGNOSTICS v_unplaced = ROW_COUNT;
  SELECT count(*) INTO v_skip FROM m111_owners WHERE outcome = 'skip';

  DELETE FROM public.item_links WHERE a_type = 'application' AND b_type = 'contact' AND role = 'application_owner';
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  IF v_so + v_owner + v_skip + v_unplaced <> v_before OR v_deleted <> v_before THEN
    RAISE EXCEPTION 'services 111: % application owners; service owner % + owner % + already held % + parked %; % removed',
      v_before, v_so, v_owner, v_skip, v_unplaced, v_deleted;
  END IF;
  RAISE NOTICE 'services 111: application_owner links=% to service_owner=% to owner=% already_held=% parked=%',
    v_before, v_so, v_owner, v_skip, v_unplaced;

  INSERT INTO m111_counts
  SELECT org_id, 'owners_' || outcome, count(*) FROM m111_owners GROUP BY org_id, outcome;
END $$;

ALTER TABLE public.item_links ENABLE TRIGGER trg_item_links_audit;

DROP INDEX IF EXISTS public.item_links_one_application_owner;

-- software and system leave the type list; refuse if a row still uses them.
DO $$
DECLARE v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM public.item_links
   WHERE a_type IN ('software', 'system') OR b_type IN ('software', 'system');
  IF v_n > 0 THEN
    RAISE EXCEPTION 'services 111: % link(s) still use the software or system type', v_n;
  END IF;
END $$;

ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_a_type_check;
ALTER TABLE public.item_links ADD CONSTRAINT item_links_a_type_check CHECK (a_type IN (
  'application', 'asset', 'catalog_item', 'credential', 'contact', 'kb_article', 'document', 'domain',
  'website', 'certificate', 'network', 'location', 'service', 'license',
  'ticket', 'recurring_ticket', 'project', 'company'));
ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_b_type_check;
ALTER TABLE public.item_links ADD CONSTRAINT item_links_b_type_check CHECK (b_type IN (
  'application', 'asset', 'catalog_item', 'credential', 'contact', 'kb_article', 'document', 'domain',
  'website', 'certificate', 'network', 'location', 'service', 'license',
  'ticket', 'recurring_ticket', 'project', 'company'));

-- ---------------------------------------------------------------------------
-- 6. applications: the service is required; the moved columns go.
-- ---------------------------------------------------------------------------

ALTER TABLE public.applications ALTER COLUMN service_id SET NOT NULL;
ALTER TABLE public.applications DROP CONSTRAINT IF EXISTS applications_service_id_fkey;
ALTER TABLE public.applications ADD CONSTRAINT applications_service_id_fkey
  FOREIGN KEY (service_id, organization_id) REFERENCES public.services(id, organization_id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_applications_service ON public.applications (service_id);
COMMENT ON COLUMN public.applications.service_id IS 'The service this application belongs to (migration 111).';

-- No CASCADE: if anything still depends on a column, fail loudly.
ALTER TABLE public.applications DROP COLUMN IF EXISTS request_handling;
ALTER TABLE public.applications DROP COLUMN IF EXISTS vendor_id;
ALTER TABLE public.applications DROP COLUMN IF EXISTS cost_per_license;
ALTER TABLE public.applications DROP COLUMN IF EXISTS license_type;

-- ---------------------------------------------------------------------------
-- 7. Database functions that read the retired tables.
-- ---------------------------------------------------------------------------

-- Nothing calls these (no route, job, trigger or other function); they only
-- read the retired access-profile, service-access and service-owner tables.
DROP FUNCTION IF EXISTS public.generate_onboarding_tasks(uuid);
DROP FUNCTION IF EXISTS public.generate_onboarding_tasks_v2(uuid);
DROP FUNCTION IF EXISTS public.generate_offboarding_tasks(uuid);
DROP FUNCTION IF EXISTS public.generate_offboarding_tasks_v2(uuid);
DROP FUNCTION IF EXISTS public.clone_job_title(uuid, character varying, uuid, uuid);

-- The delete-contact dialog's counts: service ownerships are links now.
CREATE OR REPLACE FUNCTION public.contact_deletion_impact(p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql AS $$
DECLARE
  result JSONB;
BEGIN
  SELECT jsonb_build_object(
    'open_tickets', (SELECT COUNT(*) FROM tickets t LEFT JOIN ticket_statuses ts ON t.status_id = ts.id WHERE t.contact_id = p_contact_id AND (ts.name IS NULL OR ts.name NOT IN ('Closed', 'Resolved'))),
    'closed_tickets', (SELECT COUNT(*) FROM tickets t JOIN ticket_statuses ts ON t.status_id = ts.id WHERE t.contact_id = p_contact_id AND ts.name IN ('Closed', 'Resolved')),
    'credentials', (SELECT COUNT(*) FROM item_links il WHERE il.a_type = 'contact' AND il.a_id = p_contact_id AND il.b_type = 'credential'),
    'kb_articles', (SELECT COUNT(*) FROM kb_contributors WHERE contact_id = p_contact_id),
    'documents', (SELECT COUNT(*) FROM documents WHERE created_by = (SELECT u.id FROM users u WHERE u.contact_id = p_contact_id LIMIT 1)),
    'access_requests', (SELECT COUNT(*) FROM access_requests WHERE for_contact_id = p_contact_id OR requester_id = p_contact_id),
    'group_memberships', (SELECT COUNT(*) FROM contact_group_members WHERE contact_id = p_contact_id),
    'asset_assignments', (SELECT COUNT(*) FROM asset_contacts WHERE contact_id = p_contact_id),
    'onboarding_requests', (SELECT COUNT(*) FROM onboarding_requests WHERE contact_id = p_contact_id),
    'offboarding_requests', (SELECT COUNT(*) FROM offboarding_requests WHERE contact_id = p_contact_id),
    'projects', (SELECT COUNT(*) FROM projects WHERE contact_id = p_contact_id),
    'team_memberships', (SELECT COUNT(*) FROM team_members WHERE contact_id = p_contact_id),
    'service_ownerships', (SELECT COUNT(*) FROM item_links il
                            WHERE il.a_type = 'contact' AND il.a_id = p_contact_id AND il.b_type = 'service'
                              AND il.role IN ('service_owner', 'owner'))
  ) INTO result;

  RETURN result;
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Record the move, and tidy up.
-- ---------------------------------------------------------------------------

INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                              entity_type, new_values, success)
SELECT o.id, 'system', 'services_model_migrated', 'update', 'service',
       jsonb_build_object(
         'migration', '111_services_model',
         'counts', (SELECT jsonb_object_agg(k.what, k.n) FROM (
                      SELECT what, sum(n) AS n FROM m111_counts WHERE org_id = o.id GROUP BY what) k),
         'legacy_tables', (SELECT jsonb_object_agg(r.tbl, jsonb_build_object('outcome', r.outcome, 'rows', r.row_count))
                             FROM m111_retired r WHERE r.outcome <> 'absent')),
       true
  FROM public.organizations o
 WHERE EXISTS (SELECT 1 FROM m111_counts c WHERE c.org_id = o.id);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.item_links_migration_unplaced) THEN
    DROP TABLE public.item_links_migration_unplaced;
  ELSE
    RAISE NOTICE 'item_links: % row(s) could not become links; kept whole in item_links_migration_unplaced',
      (SELECT count(*) FROM public.item_links_migration_unplaced);
  END IF;
END $$;

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
