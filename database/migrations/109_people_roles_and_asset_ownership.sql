-- 109_people_roles_and_asset_ownership.sql
--
-- Related items, step 3: people roles, application owners, and who owns an
-- asset.
--
-- 1. People roles. A link between a contact and an item may carry one of five
--    roles, from a fixed list (PEOPLE_ROLES in lib/item-links.ts, and
--    item_link_people_role_types() here):
--
--      owner              asset / system / application / software / kb_article <-> contact
--      sme                the same types <-> contact (subject matter expert)
--      site_contact       location <-> contact
--      application_owner  application <-> contact (gets the application's requests)
--      vendor_contact     company <-> contact
--
--    The validate trigger refuses one of these roles on any other pair. Every
--    other role ('primary', a certificate's usage type, ...) stays free text,
--    as 107 and 108 left it. An application has at most one application_owner.
--
--    A person at a vendor, a partner or the organization's own company may be
--    the owner, expert or site contact for a client company's item: for these
--    roles that contact's company does not count in the "two different client
--    companies" rule. A client's employee still cannot hold a role on another
--    client's item.
--
--    Contacts are soft-deleted, so a role held by someone who has left stays
--    linked and is shown as "(former)"; only a purge removes it.
--
-- 2. `application` becomes an item type (the `applications` table), and
--    applications.owner_id moves into item_links as an application_owner link
--    to the owner's contact (users.contact_id). owner_id was a foreign key to
--    users with ON DELETE SET NULL, which the FK rule forbids. Every owner is
--    accounted for: a new link, a link that already existed, or a row in
--    item_links_migration_unplaced with the reason (no contact for that user,
--    a contact shared by several user accounts, ...). The counts are checked
--    and the column is dropped only when they add up. lib/fulfillment.ts reads
--    the link and resolves it back to the user account, so requests are still
--    routed to the same person.
--
-- 3. Asset ownership. An organization uses equipment it does not own: a leased
--    copier, a vendor's imaging device, the ISP's router. assets gets
--    `ownership` ('owned' by default, 'leased', 'vendor_owned', 'rented'),
--    `owned_by_company_id` (required exactly when not 'owned'; ON DELETE
--    RESTRICT) and `ownership_ends_on` (lease or rental end; not for 'owned').
--
-- 4. credentials.company_id was ON DELETE CASCADE: deleting a company would
--    have deleted its credentials. It becomes ON DELETE RESTRICT, per the FK
--    rule (references never orphan, and never cascade from an identity).
--
-- The per-link audit trigger (107) is switched off for the owner move and on
-- again in the same transaction; one audit row per organization records the
-- move, as 107 and 108 did.
--
-- Wrapped in one transaction: on any failure nothing changes. The database
-- test runs this file inside its own transaction; it sets the psql variable
-- item_links_outer_txn so the BEGIN / COMMIT here are skipped. Every step can
-- run again on a database that already has it.

\set ON_ERROR_STOP on

\if :{?item_links_outer_txn}
\else
BEGIN;
\endif

-- ---------------------------------------------------------------------------
-- 1. `application` as an item type.
-- ---------------------------------------------------------------------------

ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_a_type_check;
ALTER TABLE public.item_links ADD CONSTRAINT item_links_a_type_check CHECK (a_type IN (
  'application', 'asset', 'credential', 'contact', 'kb_article', 'document', 'domain',
  'website', 'certificate', 'software', 'network', 'location', 'system',
  'ticket', 'recurring_ticket', 'project', 'company'));
ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_b_type_check;
ALTER TABLE public.item_links ADD CONSTRAINT item_links_b_type_check CHECK (b_type IN (
  'application', 'asset', 'credential', 'contact', 'kb_article', 'document', 'domain',
  'website', 'certificate', 'software', 'network', 'location', 'system',
  'ticket', 'recurring_ticket', 'project', 'company'));

-- 107's lookup with an `application` branch added.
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
    WHEN 'kb_article' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.kb_articles t WHERE t.id = p_id;
    WHEN 'software' THEN
      SELECT true, t.organization_id, NULL::uuid INTO item_exists, org_id, company_id
        FROM public.software t WHERE t.id = p_id;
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
      -- 'system' and 'website' have no table yet (see 107).
      item_exists := false;
  END CASE;
  item_exists := COALESCE(item_exists, false);
END;
$$;

-- Hard-deleting an application removes its links, as for every other type.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.applications'::regclass
                    AND tgname = 'trg_item_links_forget_applications') THEN
    CREATE TRIGGER trg_item_links_forget_applications
      AFTER DELETE ON public.applications
      FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('application');
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. People roles.
-- ---------------------------------------------------------------------------

-- The item types a people role may join to a contact; NULL when the role is
-- not a people role (free text, as before). Same list as PEOPLE_ROLE_ITEM_TYPES
-- in lib/item-links.ts; a test compares them.
CREATE OR REPLACE FUNCTION public.item_link_people_role_types(p_role text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_role
    WHEN 'owner' THEN ARRAY['application', 'asset', 'kb_article', 'software', 'system']
    WHEN 'sme' THEN ARRAY['application', 'asset', 'kb_article', 'software', 'system']
    WHEN 'site_contact' THEN ARRAY['location']
    WHEN 'application_owner' THEN ARRAY['application']
    WHEN 'vendor_contact' THEN ARRAY['company']
  END
$$;

-- Everything the validate trigger checks, plus the company the link belongs
-- to. `problem` is NULL when the link is acceptable.
CREATE OR REPLACE FUNCTION public.item_link_check(
  p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid, p_role text,
  OUT problem text, OUT company_id uuid)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  a record;
  b record;
  v_types text[];
  v_a_company uuid;
  v_b_company uuid;
BEGIN
  IF p_a_type IN ('system', 'website') OR p_b_type IN ('system', 'website') THEN
    problem := format('links to a %s are not supported yet (no table for that type)',
                      CASE WHEN p_a_type IN ('system', 'website') THEN p_a_type ELSE p_b_type END);
    RETURN;
  END IF;
  IF p_a_type = p_b_type AND p_a_id = p_b_id THEN
    problem := 'an item cannot be linked to itself';
    RETURN;
  END IF;

  v_types := public.item_link_people_role_types(p_role);
  IF v_types IS NOT NULL
     AND NOT ((p_a_type = 'contact' AND p_b_type = ANY (v_types))
              OR (p_b_type = 'contact' AND p_a_type = ANY (v_types))) THEN
    problem := format('the %s role joins a contact to a %s, not a %s to a %s',
                      p_role, array_to_string(v_types, ' / '), p_a_type, p_b_type);
    RETURN;
  END IF;

  a := public.item_link_end_owner(p_a_type, p_a_id);
  IF NOT a.item_exists THEN problem := format('%s %s does not exist', p_a_type, p_a_id); RETURN; END IF;
  b := public.item_link_end_owner(p_b_type, p_b_id);
  IF NOT b.item_exists THEN problem := format('%s %s does not exist', p_b_type, p_b_id); RETURN; END IF;

  IF p_org IS NULL OR a.org_id IS DISTINCT FROM p_org OR b.org_id IS DISTINCT FROM p_org THEN
    problem := 'both ends must belong to the link''s organization';
    RETURN;
  END IF;

  v_a_company := a.company_id;
  v_b_company := b.company_id;
  -- A vendor's, partner's or the organization's own person may own, know or
  -- look after a client's item; their company is not a client company here.
  IF v_types IS NOT NULL AND p_role <> 'vendor_contact' THEN
    IF p_a_type = 'contact' AND EXISTS (
         SELECT 1 FROM public.companies c
          WHERE c.id = v_a_company AND lower(c.type) IN ('internal', 'vendor', 'partner')) THEN
      v_a_company := NULL;
    END IF;
    IF p_b_type = 'contact' AND EXISTS (
         SELECT 1 FROM public.companies c
          WHERE c.id = v_b_company AND lower(c.type) IN ('internal', 'vendor', 'partner')) THEN
      v_b_company := NULL;
    END IF;
  END IF;

  IF v_a_company IS NOT NULL AND v_b_company IS NOT NULL AND v_a_company <> v_b_company THEN
    problem := 'the ends belong to different client companies';
    RETURN;
  END IF;
  company_id := COALESCE(v_a_company, v_b_company);
END;
$$;

-- Role-aware form of 107's item_link_problem; the five-argument form (used by
-- 107 and 108) is kept and checks a link without a role.
CREATE OR REPLACE FUNCTION public.item_link_problem(
  p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid, p_role text)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT (public.item_link_check(p_org, p_a_type, p_a_id, p_b_type, p_b_id, p_role)).problem
$$;

CREATE OR REPLACE FUNCTION public.item_link_problem(
  p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid)
RETURNS text LANGUAGE sql STABLE AS $$
  SELECT (public.item_link_check(p_org, p_a_type, p_a_id, p_b_type, p_b_id, NULL)).problem
$$;

CREATE OR REPLACE FUNCTION public.item_links_validate()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v record;
BEGIN
  v := public.item_link_check(NEW.organization_id, NEW.a_type, NEW.a_id, NEW.b_type, NEW.b_id, NEW.role);
  IF v.problem IS NOT NULL THEN
    RAISE EXCEPTION 'item_links: %', v.problem
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.company_id := v.company_id;
  RETURN NEW;
END;
$$;

-- One application owner per application ('application' < 'contact', so the
-- application is always the a end).
CREATE UNIQUE INDEX IF NOT EXISTS item_links_one_application_owner
  ON public.item_links (organization_id, a_id)
  WHERE a_type = 'application' AND b_type = 'contact' AND role = 'application_owner';

-- Links that already carry a people role on a pair it does not fit are left
-- alone (nothing is lost) but reported.
DO $$
DECLARE v_n bigint;
BEGIN
  SELECT count(*) INTO v_n FROM public.item_links il
   WHERE public.item_link_people_role_types(il.role) IS NOT NULL
     AND public.item_link_problem(il.organization_id, il.a_type, il.a_id, il.b_type, il.b_id, il.role) IS NOT NULL;
  IF v_n > 0 THEN
    RAISE NOTICE 'item_links: % existing link(s) carry a people role on a pair it does not fit; left as they are', v_n;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. applications.owner_id -> application_owner links.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.item_links_migration_unplaced (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    source_table text NOT NULL,
    source_row jsonb NOT NULL,
    reason text NOT NULL,
    migrated_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE public.item_links_migration_unplaced IS
  'Rows of the old link tables and columns that could not become an item_links row, kept whole with the reason (migrations 107, 108, 109). Dropped when empty.';

ALTER TABLE public.item_links DISABLE TRIGGER trg_item_links_audit;

DO $$
DECLARE
  v_before     bigint := 0;
  v_staged     bigint;
  v_links_pre  bigint;
  v_links_post bigint;
  v_inserted   bigint;
  v_skipped    bigint;
  v_unplaced   bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'applications'
                    AND column_name = 'owner_id') THEN
    RAISE NOTICE 'item_links: applications.owner_id already gone (replay); nothing to move.';
    RETURN;
  END IF;

  SELECT count(*) INTO v_before FROM public.applications WHERE owner_id IS NOT NULL;

  -- The owner's user account and its contact, and how many accounts of the
  -- organization share that contact (one is needed to route requests back to
  -- the same person).
  CREATE TEMP TABLE il109_stage ON COMMIT DROP AS
  SELECT jsonb_build_object('id', ap.id, 'organization_id', ap.organization_id,
                            'name', ap.name, 'owner_id', ap.owner_id) AS source_row,
         ap.organization_id AS org_id, ap.id AS application_id, ap.owner_id,
         u.id AS user_id, u.organization_id AS user_org_id, u.contact_id,
         (SELECT count(*) FROM public.users u2
           WHERE u2.contact_id = u.contact_id AND u2.organization_id = ap.organization_id) AS accounts_on_contact
    FROM public.applications ap
    LEFT JOIN public.users u ON u.id = ap.owner_id
   WHERE ap.owner_id IS NOT NULL;

  -- Check 1: every owner was staged.
  SELECT count(*) INTO v_staged FROM il109_stage;
  IF v_staged <> v_before THEN
    RAISE EXCEPTION 'item_links 109: staged % owners but applications holds %', v_staged, v_before;
  END IF;

  CREATE TEMP TABLE il109_sorted ON COMMIT DROP AS
  SELECT s.*, x.outcome, x.reason
    FROM il109_stage s
    CROSS JOIN LATERAL (
      SELECT CASE
               WHEN s.user_id IS NULL THEN format('owner user %s does not exist', s.owner_id)
               WHEN s.user_org_id IS DISTINCT FROM s.org_id THEN 'the owner''s user account belongs to another organization'
               WHEN s.contact_id IS NULL THEN 'the owner''s user account has no contact record'
               WHEN s.accounts_on_contact > 1 THEN
                 format('the owner''s contact is shared by %s user accounts, so requests could not be routed back to one of them',
                        s.accounts_on_contact)
               ELSE public.item_link_problem(s.org_id, 'application', s.application_id, 'contact', s.contact_id,
                                             'application_owner')
             END AS problem,
             (SELECT il.b_id FROM public.item_links il
               WHERE il.organization_id = s.org_id AND il.a_type = 'application' AND il.a_id = s.application_id
                 AND il.b_type = 'contact' AND il.role = 'application_owner') AS existing_owner
    ) p
    CROSS JOIN LATERAL (
      SELECT CASE
               WHEN p.problem IS NOT NULL THEN 'unplaced'
               WHEN p.existing_owner IS NULL THEN 'move'
               WHEN p.existing_owner = s.contact_id THEN 'skip'
               ELSE 'unplaced'
             END AS outcome,
             CASE
               WHEN p.problem IS NOT NULL THEN p.problem
               WHEN p.existing_owner IS NOT NULL AND p.existing_owner <> s.contact_id
                 THEN format('the application already has another owner (contact %s)', p.existing_owner)
             END AS reason
    ) x;

  SELECT count(*) INTO v_links_pre FROM public.item_links;

  INSERT INTO public.item_links
    (organization_id, a_type, a_id, b_type, b_id, role, note, created_by)
  SELECT org_id, 'application', application_id, 'contact', contact_id, 'application_owner', NULL, NULL::uuid
    FROM il109_sorted
   WHERE outcome = 'move';
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  INSERT INTO public.item_links_migration_unplaced (source_table, source_row, reason)
  SELECT 'applications.owner_id', source_row, reason FROM il109_sorted WHERE outcome = 'unplaced';
  GET DIAGNOSTICS v_unplaced = ROW_COUNT;

  SELECT count(*) INTO v_skipped FROM il109_sorted WHERE outcome = 'skip';
  SELECT count(*) INTO v_links_post FROM public.item_links;

  -- Check 2: every owner is a new link, an existing link, or an unplaced row,
  -- and the new links really landed.
  IF v_inserted + v_skipped + v_unplaced <> v_before THEN
    RAISE EXCEPTION 'item_links 109: applications had % owners, moved % + already linked % + unplaced %',
      v_before, v_inserted, v_skipped, v_unplaced;
  END IF;
  IF v_links_post - v_links_pre <> v_inserted THEN
    RAISE EXCEPTION 'item_links 109: inserted % links but item_links grew by %', v_inserted, v_links_post - v_links_pre;
  END IF;

  RAISE NOTICE 'item_links: applications.owner_id before=% moved=% already_linked=% unplaced=%',
    v_before, v_inserted, v_skipped, v_unplaced;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'item_links_migrated', 'update', 'item_link',
         jsonb_build_object(
           'migration', '109_people_roles_and_asset_ownership',
           'moved', (SELECT count(*) FROM il109_sorted k WHERE k.org_id = o.id AND k.outcome = 'move'),
           'already_linked', (SELECT count(*) FROM il109_sorted k WHERE k.org_id = o.id AND k.outcome = 'skip'),
           'unplaced', (SELECT count(*) FROM il109_sorted k WHERE k.org_id = o.id AND k.outcome = 'unplaced'),
           'source_rows', jsonb_build_object('applications.owner_id',
             (SELECT count(*) FROM il109_sorted k WHERE k.org_id = o.id))),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM il109_stage s WHERE s.org_id = o.id);

  -- No CASCADE: if anything still reads the column, fail loudly.
  ALTER TABLE public.applications DROP COLUMN owner_id;
END $$;

ALTER TABLE public.item_links ENABLE TRIGGER trg_item_links_audit;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.item_links_migration_unplaced) THEN
    DROP TABLE public.item_links_migration_unplaced;
  ELSE
    RAISE NOTICE 'item_links: % row(s) could not become links; kept whole in item_links_migration_unplaced',
      (SELECT count(*) FROM public.item_links_migration_unplaced);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Asset ownership.
-- ---------------------------------------------------------------------------

ALTER TABLE public.assets ADD COLUMN IF NOT EXISTS ownership character varying(20) DEFAULT 'owned' NOT NULL;
ALTER TABLE public.assets ADD COLUMN IF NOT EXISTS owned_by_company_id uuid;
ALTER TABLE public.assets ADD COLUMN IF NOT EXISTS ownership_ends_on date;

ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_ownership_check;
ALTER TABLE public.assets ADD CONSTRAINT assets_ownership_check
  CHECK (ownership IN ('owned', 'leased', 'vendor_owned', 'rented'));
-- The owning company is named exactly when the organization does not own it.
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_ownership_company_check;
ALTER TABLE public.assets ADD CONSTRAINT assets_ownership_company_check
  CHECK ((ownership = 'owned') = (owned_by_company_id IS NULL));
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_ownership_ends_check;
ALTER TABLE public.assets ADD CONSTRAINT assets_ownership_ends_check
  CHECK (ownership <> 'owned' OR ownership_ends_on IS NULL);
ALTER TABLE public.assets DROP CONSTRAINT IF EXISTS assets_owned_by_company_id_fkey;
ALTER TABLE public.assets ADD CONSTRAINT assets_owned_by_company_id_fkey
  FOREIGN KEY (owned_by_company_id) REFERENCES public.companies(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_assets_owned_by_company
  ON public.assets (owned_by_company_id) WHERE owned_by_company_id IS NOT NULL;

COMMENT ON COLUMN public.assets.ownership IS
  'owned (default), leased, vendor_owned or rented: whether the organization owns the asset or only uses it (migration 109).';
COMMENT ON COLUMN public.assets.owned_by_company_id IS
  'The company that owns an asset the organization does not own; set exactly when ownership is not owned.';
COMMENT ON COLUMN public.assets.ownership_ends_on IS
  'When a lease or rental ends, or a vendor takes the asset back; empty for owned assets.';

-- ---------------------------------------------------------------------------
-- 5. credentials.company_id: RESTRICT, not CASCADE.
-- ---------------------------------------------------------------------------

ALTER TABLE public.credentials DROP CONSTRAINT IF EXISTS credentials_company_id_fkey;
ALTER TABLE public.credentials ADD CONSTRAINT credentials_company_id_fkey
  FOREIGN KEY (company_id) REFERENCES public.companies(id) ON DELETE RESTRICT;

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
