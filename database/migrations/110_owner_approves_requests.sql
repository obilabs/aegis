-- 110_owner_approves_requests.sql
--
-- Service requests: the owner approves, IT does the work.
--
-- 1. applications.request_handling, one of
--
--      owner_approves  (default) the application owner approves a request;
--                      the fulfilment ticket goes to the IT queue
--      it_only         IT approves and fulfils; the owner is not involved
--      owner_handles   the owner approves and the fulfilment ticket is
--                      assigned to the owner
--
--    lib/request-routing.ts reads it (REQUEST_HANDLING there; a test compares
--    the lists).
--
-- 2. Every user account gets a contact. A user without one cannot hold a
--    people role, so the admin created at setup could not be made an
--    application owner. Each user without a contact is linked to the one
--    current contact of the organization with the same email address, when
--    there is exactly one and no other account uses it; otherwise a contact is
--    created from the user's name and email. Counted and checked; no role or
--    permission changes. /api/setup/complete now creates the contact with the
--    first user.
--
-- 3. A catalog item's own owner becomes a people role link, as the
--    application owner did in 109: `catalog_item` is an item type (the
--    catalog_items table) and `catalog_item_owner` joins one contact to it.
--    catalog_items.owner_id was a uuid with no foreign key. The settings list
--    read it as a Better Auth "user" id and fulfilment wrote it into
--    tickets.assigned_to (a users id). Each value is resolved either way to a
--    users row of the organization and from there to its contact; every value
--    becomes a link, matches a link that already exists, or is parked in
--    item_links_migration_unplaced with the reason. The column is dropped only
--    when the counts add up.
--
-- 4. service_requests.requester_id had a foreign key to users, while the code
--    stores and reads a contact id (every reader joins contacts), so no
--    request could be submitted. Existing values (users, by that key) are
--    moved to the user's contact (every user has one after step 2), counted,
--    and the key points at contacts. It follows the contact purge's rule for
--    request records (migration 100, lib/contact-purge.ts): ON DELETE SET
--    NULL, which only an explicit purge reaches (contacts are soft-deleted),
--    with requester_erased_at stamped by trigger and a CHECK that the
--    requester is missing only because it was erased. The request and its
--    approval decision stay; who asked is erased.
--
-- 5. request_approvals.decided_as records who decided a request: the owner,
--    IT, or an administrator overriding the owner (with the reason in
--    decision_notes; the override is also written to the audit log).
--
-- The per-link audit trigger is off for the owner move and on again in the
-- same transaction; one audit row per organization records each move, as
-- 107-109 did. Wrapped in one transaction; the database test sets the psql
-- variable item_links_outer_txn so BEGIN / COMMIT here are skipped. Every step
-- can run again on a database that already has it.

\set ON_ERROR_STOP on

\if :{?item_links_outer_txn}
\else
BEGIN;
\endif

-- ---------------------------------------------------------------------------
-- 1. applications.request_handling
-- ---------------------------------------------------------------------------

ALTER TABLE public.applications
  ADD COLUMN IF NOT EXISTS request_handling character varying(20) DEFAULT 'owner_approves' NOT NULL;
ALTER TABLE public.applications DROP CONSTRAINT IF EXISTS applications_request_handling_check;
ALTER TABLE public.applications ADD CONSTRAINT applications_request_handling_check
  CHECK (request_handling IN ('owner_approves', 'it_only', 'owner_handles'));
COMMENT ON COLUMN public.applications.request_handling IS
  'Who approves and who fulfils requests for this application: owner_approves (owner approves, IT fulfils; default), it_only (IT approves and fulfils), owner_handles (owner approves and fulfils). Migration 110.';

-- ---------------------------------------------------------------------------
-- 2. A contact for every user account.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_before  bigint;
  v_linked  bigint;
  v_created bigint;
  v_after   bigint;
BEGIN
  SELECT count(*) INTO v_before FROM public.users WHERE contact_id IS NULL;

  DROP TABLE IF EXISTS c110_users;
  CREATE TEMP TABLE c110_users ON COMMIT DROP AS
  SELECT u.id AS user_id, u.organization_id AS org_id, u.email, u.first_name, u.last_name,
         (SELECT c.id FROM public.contacts c
           WHERE c.organization_id = u.organization_id
             AND lower(c.email) = lower(u.email)
             AND COALESCE(c.is_deleted, false) = false
             AND NOT EXISTS (SELECT 1 FROM public.users o WHERE o.contact_id = c.id)
             AND (SELECT count(*) FROM public.contacts c2
                   WHERE c2.organization_id = u.organization_id
                     AND lower(c2.email) = lower(u.email)
                     AND COALESCE(c2.is_deleted, false) = false) = 1
         ) AS existing_contact,
         NULL::uuid AS new_contact
    FROM public.users u
   WHERE u.contact_id IS NULL;

  IF (SELECT count(*) FROM c110_users) <> v_before THEN
    RAISE EXCEPTION 'contacts 110: staged % users but % have no contact', (SELECT count(*) FROM c110_users), v_before;
  END IF;

  UPDATE public.users u SET contact_id = s.existing_contact
    FROM c110_users s
   WHERE u.id = s.user_id AND s.existing_contact IS NOT NULL;
  GET DIAGNOSTICS v_linked = ROW_COUNT;

  UPDATE c110_users SET new_contact = gen_random_uuid() WHERE existing_contact IS NULL;
  INSERT INTO public.contacts (id, organization_id, first_name, last_name, email, contact_type, has_portal_access)
  SELECT new_contact, org_id, NULLIF(first_name, ''), NULLIF(last_name, ''), email, 'employee', true
    FROM c110_users WHERE new_contact IS NOT NULL;
  UPDATE public.users u SET contact_id = s.new_contact
    FROM c110_users s
   WHERE u.id = s.user_id AND s.new_contact IS NOT NULL;
  GET DIAGNOSTICS v_created = ROW_COUNT;

  SELECT count(*) INTO v_after FROM public.users WHERE contact_id IS NULL;
  IF v_linked + v_created <> v_before OR v_after <> 0 THEN
    RAISE EXCEPTION 'contacts 110: % users had no contact; linked % + created %, % still without',
      v_before, v_linked, v_created, v_after;
  END IF;
  RAISE NOTICE 'contacts: users without a contact before=% linked_existing=% created=%', v_before, v_linked, v_created;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'user_contacts_backfilled', 'update', 'user',
         jsonb_build_object(
           'migration', '110_owner_approves_requests',
           'linked_existing', (SELECT count(*) FROM c110_users k WHERE k.org_id = o.id AND k.existing_contact IS NOT NULL),
           'created', (SELECT count(*) FROM c110_users k WHERE k.org_id = o.id AND k.new_contact IS NOT NULL)),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM c110_users s WHERE s.org_id = o.id);
END $$;

-- ---------------------------------------------------------------------------
-- 3a. `catalog_item` as an item type, and the catalog_item_owner role.
-- ---------------------------------------------------------------------------

ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_a_type_check;
ALTER TABLE public.item_links ADD CONSTRAINT item_links_a_type_check CHECK (a_type IN (
  'application', 'asset', 'catalog_item', 'credential', 'contact', 'kb_article', 'document', 'domain',
  'website', 'certificate', 'software', 'network', 'location', 'system',
  'ticket', 'recurring_ticket', 'project', 'company'));
ALTER TABLE public.item_links DROP CONSTRAINT IF EXISTS item_links_b_type_check;
ALTER TABLE public.item_links ADD CONSTRAINT item_links_b_type_check CHECK (b_type IN (
  'application', 'asset', 'catalog_item', 'credential', 'contact', 'kb_article', 'document', 'domain',
  'website', 'certificate', 'software', 'network', 'location', 'system',
  'ticket', 'recurring_ticket', 'project', 'company'));

-- 109's lookup with a `catalog_item` branch added.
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

-- Same list as PEOPLE_ROLE_ITEM_TYPES in lib/item-types.ts; a test compares them.
CREATE OR REPLACE FUNCTION public.item_link_people_role_types(p_role text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_role
    WHEN 'owner' THEN ARRAY['application', 'asset', 'kb_article', 'software', 'system']
    WHEN 'sme' THEN ARRAY['application', 'asset', 'kb_article', 'software', 'system']
    WHEN 'site_contact' THEN ARRAY['location']
    WHEN 'application_owner' THEN ARRAY['application']
    WHEN 'catalog_item_owner' THEN ARRAY['catalog_item']
    WHEN 'vendor_contact' THEN ARRAY['company']
  END
$$;

-- Hard-deleting a catalog item removes its links, as for every other type.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'public.catalog_items'::regclass
                    AND tgname = 'trg_item_links_forget_catalog_items') THEN
    CREATE TRIGGER trg_item_links_forget_catalog_items
      AFTER DELETE ON public.catalog_items
      FOR EACH ROW EXECUTE FUNCTION public.item_links_forget_item('catalog_item');
  END IF;
END $$;

-- One owner per catalog item ('catalog_item' < 'contact', so the item is the
-- a end).
CREATE UNIQUE INDEX IF NOT EXISTS item_links_one_catalog_item_owner
  ON public.item_links (organization_id, a_id)
  WHERE a_type = 'catalog_item' AND b_type = 'contact' AND role = 'catalog_item_owner';

-- ---------------------------------------------------------------------------
-- 3b. catalog_items.owner_id -> catalog_item_owner links.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.item_links_migration_unplaced (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    source_table text NOT NULL,
    source_row jsonb NOT NULL,
    reason text NOT NULL,
    migrated_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE public.item_links_migration_unplaced IS
  'Rows of the old link tables and columns that could not become an item_links row, kept whole with the reason (migrations 107-110). Dropped when empty.';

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
  v_has_ba     boolean := to_regclass('public."user"') IS NOT NULL;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'catalog_items'
                    AND column_name = 'owner_id') THEN
    RAISE NOTICE 'item_links: catalog_items.owner_id already gone (replay); nothing to move.';
    RETURN;
  END IF;

  SELECT count(*) INTO v_before FROM public.catalog_items WHERE owner_id IS NOT NULL;

  -- The owner as an application user (users.id, what fulfilment used) or, if
  -- not, as a Better Auth user (what the settings list read), matched to the
  -- organization's users row by email.
  DROP TABLE IF EXISTS c110_stage;
  CREATE TEMP TABLE c110_stage (
    source_row jsonb, org_id uuid, item_id uuid, owner_id uuid, user_id uuid, user_org_id uuid,
    via text, contact_id uuid, accounts_on_contact bigint
  ) ON COMMIT DROP;

  INSERT INTO c110_stage
  SELECT jsonb_build_object('id', ci.id, 'organization_id', ci.organization_id,
                            'name', ci.name, 'owner_id', ci.owner_id),
         ci.organization_id, ci.id, ci.owner_id, u.id, u.organization_id,
         CASE WHEN u.id IS NOT NULL THEN 'users' END, NULL, NULL
    FROM public.catalog_items ci
    LEFT JOIN public.users u ON u.id = ci.owner_id
   WHERE ci.owner_id IS NOT NULL;

  IF v_has_ba THEN
    UPDATE c110_stage s
       SET user_id = x.id, user_org_id = x.organization_id, via = 'better_auth'
      FROM (SELECT s2.item_id, u.id, u.organization_id
              FROM c110_stage s2
              JOIN public."user" ba ON ba.id = s2.owner_id::text
              JOIN public.users u ON u.organization_id = s2.org_id AND lower(u.email) = lower(ba.email)
             WHERE s2.user_id IS NULL) x
     WHERE s.item_id = x.item_id;
  END IF;

  UPDATE c110_stage s
     SET contact_id = u.contact_id,
         accounts_on_contact = (SELECT count(*) FROM public.users u2
                                 WHERE u2.contact_id = u.contact_id AND u2.organization_id = s.org_id)
    FROM public.users u
   WHERE u.id = s.user_id;

  -- Check 1: every owner was staged.
  SELECT count(*) INTO v_staged FROM c110_stage;
  IF v_staged <> v_before THEN
    RAISE EXCEPTION 'item_links 110: staged % owners but catalog_items holds %', v_staged, v_before;
  END IF;

  DROP TABLE IF EXISTS c110_sorted;
  CREATE TEMP TABLE c110_sorted ON COMMIT DROP AS
  SELECT s.*, x.outcome, x.reason
    FROM c110_stage s
    CROSS JOIN LATERAL (
      SELECT CASE
               WHEN s.user_id IS NULL THEN format('owner %s is not a user of this organization', s.owner_id)
               WHEN s.user_org_id IS DISTINCT FROM s.org_id THEN 'the owner''s user account belongs to another organization'
               WHEN s.contact_id IS NULL THEN 'the owner''s user account has no contact record'
               WHEN s.accounts_on_contact > 1 THEN
                 format('the owner''s contact is shared by %s user accounts, so requests could not be routed back to one of them',
                        s.accounts_on_contact)
               ELSE public.item_link_problem(s.org_id, 'catalog_item', s.item_id, 'contact', s.contact_id,
                                             'catalog_item_owner')
             END AS problem,
             (SELECT il.b_id FROM public.item_links il
               WHERE il.organization_id = s.org_id AND il.a_type = 'catalog_item' AND il.a_id = s.item_id
                 AND il.b_type = 'contact' AND il.role = 'catalog_item_owner') AS existing_owner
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
                 THEN format('the catalog item already has another owner (contact %s)', p.existing_owner)
             END AS reason
    ) x;

  SELECT count(*) INTO v_links_pre FROM public.item_links;

  INSERT INTO public.item_links
    (organization_id, a_type, a_id, b_type, b_id, role, note, created_by)
  SELECT org_id, 'catalog_item', item_id, 'contact', contact_id, 'catalog_item_owner', NULL, NULL::uuid
    FROM c110_sorted
   WHERE outcome = 'move';
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  INSERT INTO public.item_links_migration_unplaced (source_table, source_row, reason)
  SELECT 'catalog_items.owner_id', source_row, reason FROM c110_sorted WHERE outcome = 'unplaced';
  GET DIAGNOSTICS v_unplaced = ROW_COUNT;

  SELECT count(*) INTO v_skipped FROM c110_sorted WHERE outcome = 'skip';
  SELECT count(*) INTO v_links_post FROM public.item_links;

  -- Check 2: every owner is a new link, an existing link, or an unplaced row,
  -- and the new links really landed.
  IF v_inserted + v_skipped + v_unplaced <> v_before THEN
    RAISE EXCEPTION 'item_links 110: catalog_items had % owners, moved % + already linked % + unplaced %',
      v_before, v_inserted, v_skipped, v_unplaced;
  END IF;
  IF v_links_post - v_links_pre <> v_inserted THEN
    RAISE EXCEPTION 'item_links 110: inserted % links but item_links grew by %', v_inserted, v_links_post - v_links_pre;
  END IF;

  RAISE NOTICE 'item_links: catalog_items.owner_id before=% moved=% already_linked=% unplaced=%',
    v_before, v_inserted, v_skipped, v_unplaced;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'item_links_migrated', 'update', 'item_link',
         jsonb_build_object(
           'migration', '110_owner_approves_requests',
           'moved', (SELECT count(*) FROM c110_sorted k WHERE k.org_id = o.id AND k.outcome = 'move'),
           'already_linked', (SELECT count(*) FROM c110_sorted k WHERE k.org_id = o.id AND k.outcome = 'skip'),
           'unplaced', (SELECT count(*) FROM c110_sorted k WHERE k.org_id = o.id AND k.outcome = 'unplaced'),
           'source_rows', jsonb_build_object('catalog_items.owner_id',
             (SELECT count(*) FROM c110_sorted k WHERE k.org_id = o.id))),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM c110_stage s WHERE s.org_id = o.id);

  -- No CASCADE: if anything still reads the column, fail loudly.
  ALTER TABLE public.catalog_items DROP COLUMN owner_id;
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
-- 4. service_requests.requester_id is a contact.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_before    bigint;
  v_contact   bigint;
  v_moved     bigint;
  v_erased    bigint;
  v_left      bigint;
  v_target    text;
BEGIN
  SELECT confrelid::regclass::text INTO v_target
    FROM pg_constraint
   WHERE conrelid = 'public.service_requests'::regclass AND conname = 'service_requests_requester_id_fkey';
  IF v_target = 'contacts' THEN
    RAISE NOTICE 'service_requests: requester_id already refers to contacts (replay).';
    RETURN;
  END IF;

  SELECT count(*) INTO v_before FROM public.service_requests;
  SELECT count(*) INTO v_contact FROM public.service_requests sr
   WHERE EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = sr.requester_id);
  -- None on a database from before 110 (the column was NOT NULL); counted so
  -- the sum below holds for any state.
  SELECT count(*) INTO v_erased FROM public.service_requests WHERE requester_id IS NULL;

  ALTER TABLE public.service_requests DROP CONSTRAINT IF EXISTS service_requests_requester_id_fkey;

  UPDATE public.service_requests sr SET requester_id = u.contact_id
    FROM public.users u
   WHERE u.id = sr.requester_id AND u.contact_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = sr.requester_id);
  GET DIAGNOSTICS v_moved = ROW_COUNT;

  SELECT count(*) INTO v_left FROM public.service_requests sr
   WHERE sr.requester_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = sr.requester_id);
  IF v_contact + v_moved + v_erased <> v_before OR v_left <> 0 THEN
    RAISE EXCEPTION 'service_requests 110: % requests; % already a contact + % moved to the user''s contact + % without one, % left',
      v_before, v_contact, v_moved, v_erased, v_left;
  END IF;
  RAISE NOTICE 'service_requests: requests=% already_contact=% moved_to_contact=% none=%', v_before, v_contact, v_moved, v_erased;

  ALTER TABLE public.service_requests ADD CONSTRAINT service_requests_requester_id_fkey
    FOREIGN KEY (requester_id) REFERENCES public.contacts(id) ON DELETE SET NULL;
END $$;

-- Erasure on purge, as migration 100 did for access_requests.
ALTER TABLE public.service_requests ADD COLUMN IF NOT EXISTS requester_erased_at timestamp with time zone;
COMMENT ON COLUMN public.service_requests.requester_erased_at IS
  'Set when the requesting contact was purged and the link nulled.';

DROP TRIGGER IF EXISTS trg_service_requests_requester_erasure ON public.service_requests;
CREATE TRIGGER trg_service_requests_requester_erasure
  BEFORE UPDATE ON public.service_requests
  FOR EACH ROW EXECUTE FUNCTION public.stamp_contact_link_erasure('requester_id', 'requester_erased_at');

ALTER TABLE public.service_requests
  DROP CONSTRAINT IF EXISTS service_requests_requester_present,
  ADD  CONSTRAINT service_requests_requester_present
       CHECK (requester_id IS NOT NULL OR requester_erased_at IS NOT NULL);
ALTER TABLE public.service_requests ALTER COLUMN requester_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_service_requests_requester_erased
  ON public.service_requests (requester_erased_at) WHERE requester_erased_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Who decided a request.
-- ---------------------------------------------------------------------------

ALTER TABLE public.request_approvals ADD COLUMN IF NOT EXISTS decided_as character varying(20);
ALTER TABLE public.request_approvals DROP CONSTRAINT IF EXISTS request_approvals_decided_as_check;
ALTER TABLE public.request_approvals ADD CONSTRAINT request_approvals_decided_as_check
  CHECK (decided_as IS NULL OR decided_as IN ('owner', 'it', 'admin_override'));
COMMENT ON COLUMN public.request_approvals.decided_as IS
  'owner, it, or admin_override (an administrator deciding in place of the owner; the reason is in decision_notes). Migration 110.';

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
