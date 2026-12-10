-- 108_item_links_asset_tickets.sql
--
-- Related items, step 2: move `asset_tickets` into item_links.
--
-- asset_tickets (asset_id, ticket_id, relationship_type, created_at) held the
-- same ticket <-> asset links that migration 107 moved in from ticket_assets,
-- so a ticket's assets were stored in two places and the two readers (the
-- ticket page and the MTP ticket detail) read the older one. After this
-- migration every ticket <-> asset link is one row in item_links, read through
-- lib/item-links.ts.
--
-- Nothing in the application or the database writes asset_tickets (no route,
-- script, function or trigger); it only ever held rows put there by hand or by
-- an older version. It is moved the way 107 moved its eleven tables:
--
--   * relationship_type -> role. 'related' is the column's default and says
--     nothing beyond "these are linked", which for a ticket <-> asset link is
--     the link without a role (ticket_assets' non-primary links became role
--     NULL in 107). Any other value is kept as the role.
--   * A row whose ticket and asset are already linked is skipped: the ticket's
--     asset links are one per pair (the links route adds them with
--     onePerPair), so a second row would show the asset twice. Nothing is lost
--     when the row has no role or the same role as the existing link; if it
--     carries a different role it is parked instead, so that role is kept.
--   * A row that cannot become a link (an end that no longer exists, two
--     different client companies, ...) is kept whole in
--     item_links_migration_unplaced with the reason, as in 107.
--
-- Before the table is dropped the counts are checked: every source row is a
-- new link, a skipped row whose link already existed, or an unplaced row. The
-- migration aborts if a single row is unaccounted for.
--
-- The per-link audit trigger (107) is switched off for the move and on again
-- in the same transaction, and one audit row per organization records the
-- move, as 107 did: nobody added these links today.
--
-- Wrapped in one transaction: on any failure nothing changes. The database
-- test runs this file inside its own transaction; it sets the psql variable
-- item_links_outer_txn so the BEGIN / COMMIT here are skipped.

\set ON_ERROR_STOP on

\if :{?item_links_outer_txn}
\else
BEGIN;
\endif

CREATE TABLE IF NOT EXISTS public.item_links_migration_unplaced (
    id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
    source_table text NOT NULL,
    source_row jsonb NOT NULL,
    reason text NOT NULL,
    migrated_at timestamp with time zone DEFAULT now() NOT NULL
);
COMMENT ON TABLE public.item_links_migration_unplaced IS
  'Rows of the old link tables that could not become an item_links row, kept whole with the reason (migrations 107, 108). Dropped when empty.';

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
  IF to_regclass('public.asset_tickets') IS NULL THEN
    RAISE NOTICE 'item_links: asset_tickets already gone (replay); nothing to move.';
    RETURN;
  END IF;

  SELECT count(*) INTO v_before FROM public.asset_tickets;

  CREATE TEMP TABLE il108_stage ON COMMIT DROP AS
  SELECT to_jsonb(s) AS source_row,
         t.organization_id AS org_id,
         s.ticket_id, s.asset_id,
         CASE WHEN lower(btrim(s.relationship_type)) = 'related' THEN NULL
              ELSE NULLIF(btrim(s.relationship_type), '') END AS role,
         s.created_at
    FROM public.asset_tickets s LEFT JOIN public.tickets t ON t.id = s.ticket_id;

  -- Check 1: every source row was staged.
  SELECT count(*) INTO v_staged FROM il108_stage;
  IF v_staged <> v_before THEN
    RAISE EXCEPTION 'item_links 108: staged % rows but asset_tickets holds %', v_staged, v_before;
  END IF;

  -- 'asset' < 'ticket', so the canonical pair is always (asset, ticket).
  -- existing_roles: the roles of the links already between the two (no role
  -- shown as ''), or NULL when they are not linked yet.
  CREATE TEMP TABLE il108_ready ON COMMIT DROP AS
  SELECT s.*,
         public.item_link_problem(s.org_id, 'asset', s.asset_id, 'ticket', s.ticket_id) AS problem,
         (SELECT array_agg(COALESCE(il.role, ''))
            FROM public.item_links il
           WHERE il.organization_id = s.org_id
             AND il.a_type = 'asset' AND il.a_id = s.asset_id
             AND il.b_type = 'ticket' AND il.b_id = s.ticket_id) AS existing_roles
    FROM il108_stage s;

  CREATE TEMP TABLE il108_sorted ON COMMIT DROP AS
  SELECT r.*,
         CASE
           WHEN r.problem IS NOT NULL THEN 'unplaced'
           WHEN r.existing_roles IS NULL THEN 'move'
           WHEN r.role IS NULL OR r.role = ANY (r.existing_roles) THEN 'skip'
           ELSE 'unplaced'
         END AS outcome,
         CASE
           WHEN r.problem IS NOT NULL THEN r.problem
           WHEN r.existing_roles IS NOT NULL AND r.role IS NOT NULL
                AND NOT (r.role = ANY (r.existing_roles))
             THEN format('the ticket and asset are already linked; relationship_type %L kept here', r.role)
         END AS reason
    FROM il108_ready r;

  SELECT count(*) INTO v_links_pre FROM public.item_links;

  INSERT INTO public.item_links
    (organization_id, a_type, a_id, b_type, b_id, role, note, created_by, created_at)
  SELECT org_id, 'asset', asset_id, 'ticket', ticket_id, role, NULL, NULL::uuid, COALESCE(created_at, now())
    FROM il108_sorted
   WHERE outcome = 'move';
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  INSERT INTO public.item_links_migration_unplaced (source_table, source_row, reason)
  SELECT 'asset_tickets', source_row, reason FROM il108_sorted WHERE outcome = 'unplaced';
  GET DIAGNOSTICS v_unplaced = ROW_COUNT;

  SELECT count(*) INTO v_skipped FROM il108_sorted WHERE outcome = 'skip';
  SELECT count(*) INTO v_links_post FROM public.item_links;

  -- Check 2: every row is a new link, an existing link, or an unplaced row,
  -- and the new links really landed.
  IF v_inserted + v_skipped + v_unplaced <> v_before THEN
    RAISE EXCEPTION 'item_links 108: asset_tickets had % rows, moved % + already linked % + unplaced %',
      v_before, v_inserted, v_skipped, v_unplaced;
  END IF;
  IF v_links_post - v_links_pre <> v_inserted THEN
    RAISE EXCEPTION 'item_links 108: inserted % links but item_links grew by %', v_inserted, v_links_post - v_links_pre;
  END IF;

  RAISE NOTICE 'item_links: asset_tickets before=% moved=% already_linked=% unplaced=%',
    v_before, v_inserted, v_skipped, v_unplaced;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'item_links_migrated', 'update', 'item_link',
         jsonb_build_object(
           'migration', '108_item_links_asset_tickets',
           'moved', (SELECT count(*) FROM il108_sorted k WHERE k.org_id = o.id AND k.outcome = 'move'),
           'already_linked', (SELECT count(*) FROM il108_sorted k WHERE k.org_id = o.id AND k.outcome = 'skip'),
           'unplaced', (SELECT count(*) FROM il108_sorted k WHERE k.org_id = o.id AND k.outcome = 'unplaced'),
           'source_rows', jsonb_build_object('asset_tickets',
             (SELECT count(*) FROM il108_sorted k WHERE k.org_id = o.id))),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM il108_stage s WHERE s.org_id = o.id);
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

-- No CASCADE: if anything still depends on it, fail loudly.
DROP TABLE IF EXISTS public.asset_tickets;

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
