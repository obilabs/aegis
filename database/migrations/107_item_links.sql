-- 107_item_links.sql
--
-- Related items, step 1: one table for every link between two items.
--
-- Until now each pair of item types had its own small join table (asset <->
-- contact, certificate <-> asset, ticket <-> KB article, a generic credential
-- <-> contact/asset table, ...), each with its own columns and rules. This
-- migration replaces eleven of them with `item_links`:
--
--   * a link is stored ONCE, in a fixed order: (a_type, a_id) < (b_type, b_id)
--     byte-wise. It is read from both sides; there are no inverse rows to drift.
--     The order is enforced by a CHECK here and computed in exactly one place
--     in the application, lib/item-links.ts.
--   * item types come from a fixed list (the CHECK below, and ITEM_TYPES in
--     lib/item-links.ts). Adding one is a code change with a test.
--   * `role` keeps what kind of link it is ('primary', 'reference', a
--     certificate's usage type, ...); `note` keeps free text.
--
-- The ends are polymorphic, so a foreign key cannot protect them. Three
-- triggers do what foreign keys would have done:
--
--   1. trg_item_links_validate (BEFORE INSERT/UPDATE) rejects a link whose
--      ends do not exist, belong to another organization, or belong to two
--      different client companies. One end may be the organization's own
--      (company_id NULL), and the link's company_id is set from the ends.
--   2. trg_item_links_forget_<table> (AFTER DELETE on each item table) removes
--      the links of an item that is hard-deleted, which is what the old
--      tables' ON DELETE CASCADE did.
--   3. trg_item_links_audit (AFTER INSERT/DELETE) writes every added or
--      removed link to audit_log, in the same transaction, so a link change
--      that cannot be recorded does not happen (the retention purge's rule).
--      The actor comes from the transaction settings `aegis.actor_user_id` and
--      `aegis.actor_ip`, which lib/item-links.ts sets; without them the row is
--      recorded as actor_type 'system' (a cascade, or a hand-run statement).
--      The chain columns are left to migration 099's trigger.
--
-- Moved in and then dropped: asset_contacts, contact_credentials,
-- certificate_assets, credential_links, ticket_assets, ticket_document_links,
-- ticket_kb_links, recurring_ticket_assets, project_documents,
-- asset_credentials, asset_documents. Every row is accounted for: it is
-- either a link in item_links or, if it cannot become one (an end that no
-- longer exists, two different client companies, a duplicate of a link
-- already moved), a row in item_links_migration_unplaced with the whole
-- original row and the reason. The counts are checked before the old tables
-- are dropped and the migration aborts if a single row is missing.
--
-- NOT moved: service_assets and service_credentials. They point at the
-- BILLING `services` table (price, billing day), not at the planned "system"
-- item, so moving them would give their rows a meaning they never had. If they
-- hold rows they are renamed to *_legacy_backup (precedent:
-- mtp_pairings_legacy_backup, migration 092); if empty they are dropped.
--
-- Wrapped in one transaction: on any failure nothing changes.

\set ON_ERROR_STOP on

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The table.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.item_links (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
    -- The client company the link belongs to; NULL = the organization's own.
    -- Set by trg_item_links_validate from the ends, never trusted from the caller.
    company_id uuid REFERENCES public.companies(id) ON DELETE SET NULL,
    a_type text NOT NULL,
    a_id uuid NOT NULL,
    b_type text NOT NULL,
    b_id uuid NOT NULL,
    role text,
    note text,
    created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT item_links_a_type_check CHECK (a_type IN (
      'asset', 'credential', 'contact', 'kb_article', 'document', 'domain',
      'website', 'certificate', 'software', 'network', 'location', 'system',
      'ticket', 'recurring_ticket', 'project', 'company')),
    CONSTRAINT item_links_b_type_check CHECK (b_type IN (
      'asset', 'credential', 'contact', 'kb_article', 'document', 'domain',
      'website', 'certificate', 'software', 'network', 'location', 'system',
      'ticket', 'recurring_ticket', 'project', 'company')),
    -- Canonical order, byte-wise (COLLATE "C"), so it does not depend on the
    -- database's locale and matches the plain string compare in
    -- lib/item-links.ts. Strict, so an item cannot be linked to itself.
    CONSTRAINT item_links_canonical_order CHECK (
      (a_type COLLATE "C") < (b_type COLLATE "C")
      OR (a_type = b_type AND a_id < b_id)),
    CONSTRAINT item_links_role_check CHECK (
      role IS NULL OR (length(btrim(role)) BETWEEN 1 AND 50))
);

-- One link per pair and role; a pair may carry several roles.
CREATE UNIQUE INDEX IF NOT EXISTS item_links_pair_role_key
  ON public.item_links (organization_id, a_type, a_id, b_type, b_id, (COALESCE(role, '')));

-- Reading from the b side (the unique index serves the a side).
CREATE INDEX IF NOT EXISTS item_links_b_idx
  ON public.item_links (organization_id, b_type, b_id);

-- The forget trigger looks up by end without the organization.
CREATE INDEX IF NOT EXISTS item_links_a_end_idx ON public.item_links (a_type, a_id);
CREATE INDEX IF NOT EXISTS item_links_b_end_idx ON public.item_links (b_type, b_id);

COMMENT ON TABLE public.item_links IS
  'Every link between two items (migration 107). Stored once in canonical order; read from both sides via lib/item-links.ts.';

-- ---------------------------------------------------------------------------
-- 2. Who owns an end: does it exist, which organization, which company.
-- ---------------------------------------------------------------------------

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
      -- 'system' and 'website' are in the type list because the design names
      -- them, but neither has a table yet: "system" is the planned grouping
      -- item (deliberately NOT the billing `services` table), and a website /
      -- URL is today only a column on credentials (credentials.uri). An end
      -- that cannot be looked up cannot be checked, so these are refused until
      -- their tables exist and get a branch here.
      item_exists := false;
  END CASE;
  item_exists := COALESCE(item_exists, false);
END;
$$;

-- NULL when the link is acceptable, otherwise the reason it is not.
CREATE OR REPLACE FUNCTION public.item_link_problem(
  p_org uuid, p_a_type text, p_a_id uuid, p_b_type text, p_b_id uuid)
RETURNS text LANGUAGE plpgsql STABLE AS $$
DECLARE
  a record;
  b record;
BEGIN
  IF p_a_type IN ('system', 'website') OR p_b_type IN ('system', 'website') THEN
    RETURN format('links to a %s are not supported yet (no table for that type)',
                  CASE WHEN p_a_type IN ('system', 'website') THEN p_a_type ELSE p_b_type END);
  END IF;
  IF p_a_type = p_b_type AND p_a_id = p_b_id THEN
    RETURN 'an item cannot be linked to itself';
  END IF;

  a := public.item_link_end_owner(p_a_type, p_a_id);
  IF NOT a.item_exists THEN RETURN format('%s %s does not exist', p_a_type, p_a_id); END IF;
  b := public.item_link_end_owner(p_b_type, p_b_id);
  IF NOT b.item_exists THEN RETURN format('%s %s does not exist', p_b_type, p_b_id); END IF;

  IF p_org IS NULL OR a.org_id IS DISTINCT FROM p_org OR b.org_id IS DISTINCT FROM p_org THEN
    RETURN 'both ends must belong to the link''s organization';
  END IF;
  IF a.company_id IS NOT NULL AND b.company_id IS NOT NULL AND a.company_id <> b.company_id THEN
    RETURN 'the ends belong to different client companies';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.item_links_validate()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_problem text;
  a record;
  b record;
BEGIN
  v_problem := public.item_link_problem(NEW.organization_id, NEW.a_type, NEW.a_id, NEW.b_type, NEW.b_id);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION 'item_links: %', v_problem
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  a := public.item_link_end_owner(NEW.a_type, NEW.a_id);
  b := public.item_link_end_owner(NEW.b_type, NEW.b_id);
  NEW.company_id := COALESCE(a.company_id, b.company_id);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_item_links_validate ON public.item_links;
CREATE TRIGGER trg_item_links_validate
  BEFORE INSERT OR UPDATE ON public.item_links
  FOR EACH ROW EXECUTE FUNCTION public.item_links_validate();

-- ---------------------------------------------------------------------------
-- 3. Hard-deleting an item removes its links (the old ON DELETE CASCADE).
--    Soft deletes (deleted_at / is_deleted) leave links in place on purpose.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.item_links_forget_item()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.item_links
   WHERE (a_type = TG_ARGV[0] AND a_id = OLD.id)
      OR (b_type = TG_ARGV[0] AND b_id = OLD.id);
  RETURN OLD;
END;
$$;

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('assets', 'asset'), ('credentials', 'credential'), ('contacts', 'contact'),
    ('kb_articles', 'kb_article'), ('documents', 'document'), ('domains', 'domain'),
    ('certificates', 'certificate'), ('software', 'software'), ('networks', 'network'),
    ('locations', 'location'), ('tickets', 'ticket'), ('recurring_tickets', 'recurring_ticket'),
    ('projects', 'project'), ('companies', 'company')
  ) AS v(tbl, item_type) LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM pg_trigger
       WHERE tgrelid = ('public.' || r.tbl)::regclass
         AND tgname = 'trg_item_links_forget_' || r.tbl);
    EXECUTE format(
      'CREATE TRIGGER %I AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item(%L)',
      'trg_item_links_forget_' || r.tbl, r.tbl, r.item_type);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Move the old link tables in.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.item_links_migration_unplaced (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    source_table text NOT NULL,
    source_row jsonb NOT NULL,
    reason text NOT NULL,
    migrated_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE public.item_links_migration_unplaced IS
  'Rows of the pre-107 link tables that could not become an item_links row, kept whole with the reason. Dropped by migration 107 when empty.';

DO $$
DECLARE
  v_sources text[] := ARRAY[
    'asset_contacts', 'contact_credentials', 'certificate_assets', 'credential_links',
    'ticket_assets', 'ticket_document_links', 'ticket_kb_links', 'recurring_ticket_assets',
    'project_documents', 'asset_credentials', 'asset_documents'];
  v_src        text;
  v_n          bigint;
  v_before     jsonb := '{}'::jsonb;
  v_staged     bigint;
  v_expected   bigint := 0;
  v_links_pre  bigint;
  v_links_post bigint;
  v_inserted   bigint;
  v_unplaced   bigint;
  r            record;
BEGIN
  -- Count every source row first. A table that is already gone (replay) counts 0.
  FOREACH v_src IN ARRAY v_sources LOOP
    IF to_regclass('public.' || v_src) IS NULL THEN
      v_n := 0;
    ELSE
      EXECUTE format('SELECT count(*) FROM public.%I', v_src) INTO v_n;
    END IF;
    v_before := v_before || jsonb_build_object(v_src, v_n);
    v_expected := v_expected + v_n;
  END LOOP;

  IF v_expected = 0 THEN
    RAISE NOTICE 'item_links: no rows to move (fresh install or replay).';
  END IF;

  CREATE TEMP TABLE il_stage (
    source_table text NOT NULL,
    source_row   jsonb NOT NULL,
    org_id       uuid,
    x_type text NOT NULL, x_id uuid NOT NULL,
    y_type text NOT NULL, y_id uuid NOT NULL,
    role   text,
    note   text,
    created_by uuid,
    created_at timestamptz
  ) ON COMMIT DROP;

  -- One INSERT per source. The org comes from the source row when it has one,
  -- otherwise from the first end. Extra columns become role / note:
  --   asset_contacts       relationship_type -> role; is_primary + notes -> note
  --   contact_credentials  is_primary -> role 'primary'; notes -> note
  --   certificate_assets   usage_type -> role; installed_at / verified_at -> note
  --   credential_links     link_type is the other end's type (see below)
  --   ticket_assets        is_primary -> role 'primary'; notes -> note
  --   ticket_document_links, ticket_kb_links   link_type -> role
  --   project_documents    document_type -> role; description -> note
  IF to_regclass('public.asset_contacts') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'asset_contacts', to_jsonb(s), a.organization_id,
           'asset', s.asset_id, 'contact', s.contact_id,
           NULLIF(btrim(s.relationship_type), ''),
           NULLIF(concat_ws('; ', CASE WHEN s.is_primary THEN 'Primary contact' END,
                            NULLIF(btrim(s.notes), '')), ''),
           s.created_by, s.created_at
      FROM public.asset_contacts s LEFT JOIN public.assets a ON a.id = s.asset_id;
  END IF;

  IF to_regclass('public.contact_credentials') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'contact_credentials', to_jsonb(s), c.organization_id,
           'credential', s.credential_id, 'contact', s.contact_id,
           CASE WHEN s.is_primary THEN 'primary' END,
           NULLIF(btrim(s.notes), ''),
           s.created_by, s.created_at
      FROM public.contact_credentials s LEFT JOIN public.credentials c ON c.id = s.credential_id;
  END IF;

  IF to_regclass('public.certificate_assets') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'certificate_assets', to_jsonb(s), c.organization_id,
           'certificate', s.certificate_id, 'asset', s.asset_id,
           NULLIF(btrim(s.usage_type), ''),
           NULLIF(concat_ws('; ',
             'Installed ' || to_char(s.installed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"'),
             'Verified '  || to_char(s.verified_at  AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"')), ''),
           NULL::uuid, s.created_at
      FROM public.certificate_assets s LEFT JOIN public.certificates c ON c.id = s.certificate_id;
  END IF;

  -- credential_links.link_id has no foreign key; link_type names the table it
  -- points at. The code only ever wrote 'contact' and 'asset'. Any value that
  -- is not an item type (or is 'system' / 'website') is staged as-is and the
  -- validity check below parks it in item_links_migration_unplaced.
  IF to_regclass('public.credential_links') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'credential_links', to_jsonb(s), c.organization_id,
           'credential', s.credential_id, lower(btrim(s.link_type)), s.link_id,
           NULL, NULL, NULL::uuid, s.created_at
      FROM public.credential_links s LEFT JOIN public.credentials c ON c.id = s.credential_id;
  END IF;

  IF to_regclass('public.ticket_assets') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'ticket_assets', to_jsonb(s), t.organization_id,
           'ticket', s.ticket_id, 'asset', s.asset_id,
           CASE WHEN s.is_primary THEN 'primary' END,
           NULLIF(btrim(s.notes), ''),
           s.created_by, s.created_at
      FROM public.ticket_assets s LEFT JOIN public.tickets t ON t.id = s.ticket_id;
  END IF;

  IF to_regclass('public.ticket_document_links') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'ticket_document_links', to_jsonb(s), s.organization_id,
           'ticket', s.ticket_id, 'document', s.document_id,
           NULLIF(btrim(s.link_type), ''), NULL,
           s.created_by, s.created_at
      FROM public.ticket_document_links s;
  END IF;

  IF to_regclass('public.ticket_kb_links') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'ticket_kb_links', to_jsonb(s), s.organization_id,
           'ticket', s.ticket_id, 'kb_article', s.kb_article_id,
           NULLIF(btrim(s.link_type), ''), NULL,
           s.created_by, s.created_at
      FROM public.ticket_kb_links s;
  END IF;

  IF to_regclass('public.recurring_ticket_assets') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'recurring_ticket_assets', to_jsonb(s), rt.organization_id,
           'recurring_ticket', s.recurring_ticket_id, 'asset', s.asset_id,
           NULL, NULL, NULL::uuid, s.created_at
      FROM public.recurring_ticket_assets s LEFT JOIN public.recurring_tickets rt ON rt.id = s.recurring_ticket_id;
  END IF;

  IF to_regclass('public.project_documents') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'project_documents', to_jsonb(s), p.organization_id,
           'project', s.project_id, 'document', s.document_id,
           NULLIF(btrim(s.document_type), ''), NULLIF(btrim(s.description), ''),
           s.created_by, s.created_at
      FROM public.project_documents s LEFT JOIN public.projects p ON p.id = s.project_id;
  END IF;

  IF to_regclass('public.asset_credentials') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'asset_credentials', to_jsonb(s), a.organization_id,
           'asset', s.asset_id, 'credential', s.credential_id,
           NULL, NULL, NULL::uuid, s.created_at
      FROM public.asset_credentials s LEFT JOIN public.assets a ON a.id = s.asset_id;
  END IF;

  IF to_regclass('public.asset_documents') IS NOT NULL THEN
    INSERT INTO il_stage
    SELECT 'asset_documents', to_jsonb(s), a.organization_id,
           'asset', s.asset_id, 'document', s.document_id,
           NULL, NULL, NULL::uuid, s.created_at
      FROM public.asset_documents s LEFT JOIN public.assets a ON a.id = s.asset_id;
  END IF;

  -- Check 1: every source row was staged.
  SELECT count(*) INTO v_staged FROM il_stage;
  IF v_staged <> v_expected THEN
    RAISE EXCEPTION 'item_links migration: staged % rows but the old tables hold %', v_staged, v_expected;
  END IF;

  -- Canonical order (the same rule as the CHECK and lib/item-links.ts), the
  -- validity check, and duplicate detection.
  CREATE TEMP TABLE il_ready ON COMMIT DROP AS
  SELECT s.*,
         CASE WHEN s.x_type NOT IN ('asset', 'credential', 'contact', 'kb_article', 'document', 'domain',
                                    'website', 'certificate', 'software', 'network', 'location', 'system',
                                    'ticket', 'recurring_ticket', 'project', 'company')
              THEN format('%s is not an item type', s.x_type)
              WHEN s.y_type NOT IN ('asset', 'credential', 'contact', 'kb_article', 'document', 'domain',
                                    'website', 'certificate', 'software', 'network', 'location', 'system',
                                    'ticket', 'recurring_ticket', 'project', 'company')
              THEN format('%s is not an item type', s.y_type)
              ELSE public.item_link_problem(s.org_id, s.x_type, s.x_id, s.y_type, s.y_id)
         END AS problem,
         CASE WHEN (s.x_type COLLATE "C") < (s.y_type COLLATE "C")
                OR (s.x_type = s.y_type AND s.x_id < s.y_id) THEN true ELSE false END AS x_first
    FROM il_stage s;

  CREATE TEMP TABLE il_ranked ON COMMIT DROP AS
  SELECT q.*,
         CASE WHEN q.x_first THEN q.x_type ELSE q.y_type END AS a_type,
         CASE WHEN q.x_first THEN q.x_id   ELSE q.y_id   END AS a_id,
         CASE WHEN q.x_first THEN q.y_type ELSE q.x_type END AS b_type,
         CASE WHEN q.x_first THEN q.y_id   ELSE q.x_id   END AS b_id,
         row_number() OVER (
           PARTITION BY q.org_id,
                        CASE WHEN q.x_first THEN q.x_type ELSE q.y_type END,
                        CASE WHEN q.x_first THEN q.x_id   ELSE q.y_id   END,
                        CASE WHEN q.x_first THEN q.y_type ELSE q.x_type END,
                        CASE WHEN q.x_first THEN q.y_id   ELSE q.x_id   END,
                        COALESCE(q.role, '')
           ORDER BY q.created_at NULLS LAST, q.source_table, q.source_row::text) AS dup_rank
    FROM il_ready q
   WHERE q.problem IS NULL;

  SELECT count(*) INTO v_links_pre FROM public.item_links;

  INSERT INTO public.item_links
    (organization_id, a_type, a_id, b_type, b_id, role, note, created_by, created_at)
  SELECT org_id, a_type, a_id, b_type, b_id, role, note, created_by, COALESCE(created_at, now())
    FROM il_ranked
   WHERE dup_rank = 1;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  INSERT INTO public.item_links_migration_unplaced (source_table, source_row, reason)
  SELECT source_table, source_row, problem FROM il_ready WHERE problem IS NOT NULL
  UNION ALL
  SELECT source_table, source_row, 'duplicate of a link already moved (same two items and role)'
    FROM il_ranked WHERE dup_rank > 1;
  GET DIAGNOSTICS v_unplaced = ROW_COUNT;

  SELECT count(*) INTO v_links_post FROM public.item_links;

  -- Check 2: every staged row is now a link or an unplaced row, and the links
  -- really landed.
  IF v_inserted + v_unplaced <> v_staged THEN
    RAISE EXCEPTION 'item_links migration: % rows staged but % moved + % unplaced', v_staged, v_inserted, v_unplaced;
  END IF;
  IF v_links_post - v_links_pre <> v_inserted THEN
    RAISE EXCEPTION 'item_links migration: inserted % links but item_links grew by %', v_inserted, v_links_post - v_links_pre;
  END IF;

  FOR r IN
    SELECT rd.source_table,
           count(*) FILTER (WHERE rk.dup_rank = 1) AS moved,
           count(*) FILTER (WHERE rd.problem IS NOT NULL OR rk.dup_rank > 1) AS unplaced
      FROM il_ready rd
      LEFT JOIN il_ranked rk
        ON rk.source_table = rd.source_table AND rk.source_row = rd.source_row
     GROUP BY rd.source_table ORDER BY rd.source_table
  LOOP
    -- Check 3, per table: the source count equals moved + unplaced.
    IF (v_before ->> r.source_table)::bigint <> r.moved + r.unplaced THEN
      RAISE EXCEPTION 'item_links migration: % had % rows, moved % + unplaced %',
        r.source_table, v_before ->> r.source_table, r.moved, r.unplaced;
    END IF;
    RAISE NOTICE 'item_links: % before=% moved=% unplaced=%',
      r.source_table, v_before ->> r.source_table, r.moved, r.unplaced;
  END LOOP;
  RAISE NOTICE 'item_links: total before=% moved=% unplaced=%', v_expected, v_inserted, v_unplaced;

  -- One audit row per organization for the move itself (the per-link audit
  -- trigger is installed after this block, so moved rows are not each
  -- recorded as a new link: nobody added them today).
  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'item_links_migrated', 'update', 'item_link',
         jsonb_build_object(
           'migration', '107_item_links',
           'moved', (SELECT count(*) FROM il_ranked k WHERE k.org_id = o.id AND k.dup_rank = 1),
           'unplaced', (SELECT count(*) FROM il_ready d WHERE d.org_id IS NOT DISTINCT FROM o.id
                          AND (d.problem IS NOT NULL
                               OR EXISTS (SELECT 1 FROM il_ranked k WHERE k.source_table = d.source_table
                                            AND k.source_row = d.source_row AND k.dup_rank > 1))),
           'source_rows', v_before),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM il_stage s WHERE s.org_id = o.id);
END $$;

-- Drop the unplaced table again when nothing needed it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.item_links_migration_unplaced) THEN
    DROP TABLE public.item_links_migration_unplaced;
  ELSE
    RAISE NOTICE 'item_links: % row(s) could not become links; kept whole in item_links_migration_unplaced',
      (SELECT count(*) FROM public.item_links_migration_unplaced);
  END IF;
END $$;

-- No CASCADE: if anything still depends on one of these, fail loudly.
DROP TABLE IF EXISTS public.asset_contacts;
DROP TABLE IF EXISTS public.contact_credentials;
DROP TABLE IF EXISTS public.certificate_assets;
DROP TABLE IF EXISTS public.credential_links;
DROP TABLE IF EXISTS public.ticket_assets;
DROP TABLE IF EXISTS public.ticket_document_links;
DROP TABLE IF EXISTS public.ticket_kb_links;
DROP TABLE IF EXISTS public.recurring_ticket_assets;
DROP TABLE IF EXISTS public.project_documents;
DROP TABLE IF EXISTS public.asset_credentials;
DROP TABLE IF EXISTS public.asset_documents;

-- service_assets / service_credentials: billing services, not items. Kept if
-- they hold anything, dropped if empty (see the header).
DO $$
DECLARE
  v_tbl text;
  v_n   bigint;
BEGIN
  FOREACH v_tbl IN ARRAY ARRAY['service_assets', 'service_credentials'] LOOP
    IF to_regclass('public.' || v_tbl) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('SELECT count(*) FROM public.%I', v_tbl) INTO v_n;
    IF v_n = 0 THEN
      EXECUTE format('DROP TABLE public.%I', v_tbl);
      RAISE NOTICE 'item_links: % was empty; dropped', v_tbl;
    ELSIF to_regclass('public.' || v_tbl || '_legacy_backup') IS NULL THEN
      EXECUTE format('ALTER TABLE public.%I RENAME TO %I', v_tbl, v_tbl || '_legacy_backup');
      RAISE NOTICE 'item_links: % held % row(s); renamed to %_legacy_backup', v_tbl, v_n, v_tbl;
    END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------
-- 5. Audit every link added or removed from now on.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.item_links_audit()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_row     public.item_links;
  v_actor   text := NULLIF(current_setting('aegis.actor_user_id', true), '');
  v_user_id uuid;
  v_email   text;
  v_name    text;
  v_ip      text := NULLIF(current_setting('aegis.actor_ip', true), '');
BEGIN
  IF TG_OP = 'INSERT' THEN v_row := NEW; ELSE v_row := OLD; END IF;

  IF v_actor ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT u.id, u.email INTO v_user_id, v_email FROM public.users u WHERE u.id = v_actor::uuid;
    IF v_email IS NOT NULL THEN
      SELECT ba.name INTO v_name FROM public."user" ba WHERE ba.email = v_email LIMIT 1;
    END IF;
  END IF;

  INSERT INTO public.audit_log (
    organization_id, actor_type, user_id, actor_email, actor_name, actor_ip,
    action, action_category, entity_type, entity_id, entity_name,
    old_values, new_values, success)
  VALUES (
    v_row.organization_id,
    CASE WHEN v_user_id IS NULL THEN 'system' ELSE 'user' END,
    v_user_id, v_email, COALESCE(v_name, v_email), left(v_ip, 45),
    CASE WHEN TG_OP = 'INSERT' THEN 'item_link_added' ELSE 'item_link_removed' END,
    CASE WHEN TG_OP = 'INSERT' THEN 'create' ELSE 'delete' END,
    'item_link', v_row.id,
    left(v_row.a_type || ' ' || v_row.a_id || ' <-> ' || v_row.b_type || ' ' || v_row.b_id, 255),
    CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(v_row) END,
    CASE WHEN TG_OP = 'INSERT' THEN to_jsonb(v_row) END,
    true);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_item_links_audit ON public.item_links;
CREATE TRIGGER trg_item_links_audit
  AFTER INSERT OR DELETE ON public.item_links
  FOR EACH ROW EXECUTE FUNCTION public.item_links_audit();

COMMIT;
