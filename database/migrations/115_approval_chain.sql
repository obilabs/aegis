-- 115_approval_chain.sql
--
-- Service requests: who approves is set on the service, and each approval
-- step's approver is decided when the step starts and recorded.
--
-- 1. services.approval_chain: who approves requests for the service.
--
--      none                no approval; straight to fulfilment
--      manager             the requester's manager
--      service_owner       the service owner (the catalog item's own owner
--                          first, as before)
--      manager_then_owner  the manager, then the owner once the manager approves
--      it                  IT (an administrator or a role with triage)
--
--    NULL means the organization default, organizations.settings
--    ->> 'request_approval_chain'; a missing key means service_owner, so an
--    install from before this migration behaves as it did.
--
-- 2. services.request_handling now says only who fulfils: it_fulfils (the
--    fulfilment ticket goes to the IT queue; default) or owner_fulfils (it is
--    assigned to the owner). Until now it said who approves as well, so the
--    old values are split, nothing stored twice:
--
--      owner_approves  ->  approval_chain NULL (the default: service_owner),
--                          request_handling it_fulfils
--      it_only         ->  approval_chain it, request_handling it_fulfils
--      owner_handles   ->  approval_chain service_owner, request_handling
--                          owner_fulfils
--
--    Counted per organization and audited; the counts must add up.
--
-- 3. request_approvals is one row per approval step, written when the step
--    starts: step_order (its place in the chain), approver_kind (manager,
--    owner or it), approver_id (the person asked; empty for an IT step, which
--    any IT person other than the requester decides) and route_reason (why
--    that approver: the manager, the service owner, no manager on record, the
--    requester cannot approve their own request, ...). A step keeps its
--    approver while it waits. When it is decided: decision, decided_at,
--    decided_as (manager / owner / it / stand_in / it_override; owner, it and
--    admin_override stay for rows from 110), decided_by (who pressed the
--    button) and delegated_from (whose step a stand-in decided). At most one
--    step of a request waits at a time. Rows from before 115 keep their
--    meaning: decided_by is set from approver_id, approver_kind from
--    decided_as.
--
-- 4. service_requests.cancel_reason: cancelling needs a reason.
--    service_requests.approval_chain: the chain the request follows, fixed
--    when it is submitted (none when its catalog item does not ask for
--    approval). Changing the service, the organization default or the
--    catalog item later does not change a submitted request. Requests waiting
--    for approval get the chain they follow today.
--
-- 6. catalog_items.approval_chain replaces catalog_items.requires_approval:
--    one setting per thing. NULL uses the item's application's service (or
--    the organization default when it has no application); the same five
--    values otherwise. requires_approval = false becomes none, true (or
--    unset) becomes NULL; counted per organization and audited, then
--    requires_approval is dropped. The portal APIs still return a
--    requires_approval derived from the chain.
--
-- 7. contacts.reports_to_id is checked by a trigger (the rule, like Helios's
--    reporting_manager_id trigger): a person is not their own manager, a
--    manager is not someone who (directly or not) reports to them, and a new
--    manager is a current contact of the same organization. Existing data is
--    checked first; a loop or a cross-organization manager stops the
--    migration with counts only.
--
-- 3a. Before the new checks, request_approvals rows from before 115 are made
--    to fit: a decision outside approved / rejected / cancelled is mapped
--    (pending, waiting or empty: not decided; approve, reject, deny, cancel
--    and their spellings to the decision they mean) and anything else stops
--    the migration with the values found. A row still undecided from before
--    115 (no approver_kind) is not a step this model knows, so it is marked
--    superseded and kept as history; the request then gets its step from 5.
--    If a request still has more than one undecided row, the newest is kept
--    and the others are superseded.
--
-- 5. Every request waiting for approval without a waiting step gets one,
--    resolved once with the rules of lib/request-routing.ts (resolveStep):
--    the manager (contacts.reports_to_id, an active account), or the owner
--    (catalog item owner, else service owner, a tracked role and an active
--    account), else IT with the reason; an approver who is the requester goes
--    to IT. Nobody is notified for these. Requests keep waiting; nothing is
--    approved by the migration. The requester is their contact: any user
--    account of it counts as the requester.
--
-- Wrapped in one transaction (skipped when the database tests set
-- item_links_outer_txn). Every step can run again on a database that already
-- has it.

\set ON_ERROR_STOP on

\if :{?item_links_outer_txn}
\else
BEGIN;
\endif

-- ---------------------------------------------------------------------------
-- 1 and 2. services.approval_chain; request_handling is who fulfils.
-- ---------------------------------------------------------------------------

ALTER TABLE public.services ADD COLUMN IF NOT EXISTS approval_chain character varying(30);
ALTER TABLE public.services DROP CONSTRAINT IF EXISTS services_approval_chain_check;
ALTER TABLE public.services ADD CONSTRAINT services_approval_chain_check
  CHECK (approval_chain IS NULL OR approval_chain IN ('none', 'manager', 'service_owner', 'manager_then_owner', 'it'));
COMMENT ON COLUMN public.services.approval_chain IS
  'Who approves requests: none, manager, service_owner, manager_then_owner or it. NULL uses the organization default (organizations.settings request_approval_chain; missing means service_owner). Migration 115.';

ALTER TABLE public.services DROP CONSTRAINT IF EXISTS services_request_handling_check;

DO $$
DECLARE
  v_before      bigint;
  v_default     bigint;
  v_it          bigint;
  v_owner       bigint;
  v_after_old   bigint;
BEGIN
  SELECT count(*) INTO v_before FROM public.services
   WHERE request_handling IN ('owner_approves', 'it_only', 'owner_handles');

  DROP TABLE IF EXISTS m115_services;
  CREATE TEMP TABLE m115_services ON COMMIT DROP AS
  SELECT id, organization_id AS org_id, request_handling AS old_handling
    FROM public.services
   WHERE request_handling IN ('owner_approves', 'it_only', 'owner_handles');

  UPDATE public.services s SET request_handling = 'it_fulfils'
    FROM m115_services m WHERE s.id = m.id AND m.old_handling = 'owner_approves';
  GET DIAGNOSTICS v_default = ROW_COUNT;

  UPDATE public.services s
     SET request_handling = 'it_fulfils', approval_chain = COALESCE(s.approval_chain, 'it')
    FROM m115_services m WHERE s.id = m.id AND m.old_handling = 'it_only';
  GET DIAGNOSTICS v_it = ROW_COUNT;

  UPDATE public.services s
     SET request_handling = 'owner_fulfils', approval_chain = COALESCE(s.approval_chain, 'service_owner')
    FROM m115_services m WHERE s.id = m.id AND m.old_handling = 'owner_handles';
  GET DIAGNOSTICS v_owner = ROW_COUNT;

  SELECT count(*) INTO v_after_old FROM public.services
   WHERE request_handling NOT IN ('it_fulfils', 'owner_fulfils') OR request_handling IS NULL;
  IF v_default + v_it + v_owner <> v_before OR v_after_old <> 0 THEN
    RAISE EXCEPTION 'services 115: % services had the old request handling; moved % + % + %, % still not it_fulfils / owner_fulfils',
      v_before, v_default, v_it, v_owner, v_after_old;
  END IF;
  RAISE NOTICE 'services: request handling split owner_approves=% it_only=% owner_handles=%', v_default, v_it, v_owner;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'services_approval_chain_split', 'update', 'service',
         jsonb_build_object(
           'migration', '115_approval_chain',
           'owner_approves_to_default', (SELECT count(*) FROM m115_services m WHERE m.org_id = o.id AND m.old_handling = 'owner_approves'),
           'it_only_to_it', (SELECT count(*) FROM m115_services m WHERE m.org_id = o.id AND m.old_handling = 'it_only'),
           'owner_handles_to_owner_fulfils', (SELECT count(*) FROM m115_services m WHERE m.org_id = o.id AND m.old_handling = 'owner_handles')),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM m115_services m WHERE m.org_id = o.id);
END $$;

ALTER TABLE public.services ALTER COLUMN request_handling SET DEFAULT 'it_fulfils';
ALTER TABLE public.services ADD CONSTRAINT services_request_handling_check
  CHECK (request_handling IN ('it_fulfils', 'owner_fulfils'));
COMMENT ON COLUMN public.services.request_handling IS
  'Who fulfils approved requests: it_fulfils (the IT queue; default) or owner_fulfils (assigned to the owner). Who approves is approval_chain. Migration 115.';

-- ---------------------------------------------------------------------------
-- 6. catalog_items.approval_chain replaces requires_approval.
-- ---------------------------------------------------------------------------

ALTER TABLE public.catalog_items ADD COLUMN IF NOT EXISTS approval_chain character varying(30);
ALTER TABLE public.catalog_items DROP CONSTRAINT IF EXISTS catalog_items_approval_chain_check;
ALTER TABLE public.catalog_items ADD CONSTRAINT catalog_items_approval_chain_check
  CHECK (approval_chain IS NULL OR approval_chain IN ('none', 'manager', 'service_owner', 'manager_then_owner', 'it'));
COMMENT ON COLUMN public.catalog_items.approval_chain IS
  'Who approves requests for this item: none, manager, service_owner, manager_then_owner or it. NULL uses its application''s service, or the organization default when it has no application. Replaces requires_approval (migration 115).';

DO $$
DECLARE
  v_items   bigint;
  v_none    bigint;
  v_inherit bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'catalog_items'
                    AND column_name = 'requires_approval') THEN
    RETURN;  -- already moved
  END IF;
  SELECT count(*) INTO v_items FROM public.catalog_items;
  DROP TABLE IF EXISTS m115_items;
  CREATE TEMP TABLE m115_items ON COMMIT DROP AS
  SELECT id, organization_id AS org_id, (requires_approval IS NOT DISTINCT FROM false) AS no_approval
    FROM public.catalog_items WHERE approval_chain IS NULL;
  EXECUTE 'UPDATE public.catalog_items ci SET approval_chain = ''none''
             FROM m115_items m WHERE ci.id = m.id AND m.no_approval';
  GET DIAGNOSTICS v_none = ROW_COUNT;
  SELECT count(*) INTO v_inherit FROM m115_items WHERE NOT no_approval;
  IF v_none + v_inherit + (SELECT count(*) FROM public.catalog_items ci
                            WHERE NOT EXISTS (SELECT 1 FROM m115_items m WHERE m.id = ci.id)) <> v_items THEN
    RAISE EXCEPTION 'catalog_items 115: % items; % to none + % to the service setting do not add up', v_items, v_none, v_inherit;
  END IF;
  RAISE NOTICE 'catalog_items: requires_approval moved: none=% service setting=%', v_none, v_inherit;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'catalog_items_approval_chain_set', 'update', 'catalog_item',
         jsonb_build_object(
           'migration', '115_approval_chain',
           'requires_approval_false_to_none', (SELECT count(*) FROM m115_items m WHERE m.org_id = o.id AND m.no_approval),
           'requires_approval_true_to_service_setting', (SELECT count(*) FROM m115_items m WHERE m.org_id = o.id AND NOT m.no_approval)),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM m115_items m WHERE m.org_id = o.id);
END $$;

-- ---------------------------------------------------------------------------
-- 3. request_approvals: one row per step, its approver recorded at the start.
-- ---------------------------------------------------------------------------

ALTER TABLE public.request_approvals ADD COLUMN IF NOT EXISTS approver_kind character varying(20);
ALTER TABLE public.request_approvals ADD COLUMN IF NOT EXISTS route_reason character varying(40);
ALTER TABLE public.request_approvals ADD COLUMN IF NOT EXISTS decided_by uuid;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'public.request_approvals'::regclass
                    AND conname = 'request_approvals_decided_by_fkey') THEN
    ALTER TABLE public.request_approvals ADD CONSTRAINT request_approvals_decided_by_fkey
      FOREIGN KEY (decided_by) REFERENCES public.users(id) ON DELETE RESTRICT;
  END IF;
END $$;

-- An IT step has no single approver.
ALTER TABLE public.request_approvals ALTER COLUMN approver_id DROP NOT NULL;

-- 3a. Rows from before 115 made to fit the checks below.
ALTER TABLE public.request_approvals DROP CONSTRAINT IF EXISTS request_approvals_decision_check;
DROP INDEX IF EXISTS public.request_approvals_one_waiting;
DO $$
DECLARE
  v_bad       text;
  v_mapped    bigint;
  v_legacy    bigint;
  v_dupes     bigint;
BEGIN
  UPDATE public.request_approvals
     SET decision = CASE
           WHEN lower(btrim(decision)) IN ('pending', 'waiting', '') THEN NULL
           WHEN lower(btrim(decision)) IN ('approve', 'approved') THEN 'approved'
           WHEN lower(btrim(decision)) IN ('reject', 'rejected', 'deny', 'denied') THEN 'rejected'
           WHEN lower(btrim(decision)) IN ('cancel', 'cancelled', 'canceled') THEN 'cancelled'
           ELSE decision END
   WHERE decision IS NOT NULL
     AND decision NOT IN ('approved', 'rejected', 'cancelled', 'superseded')
     AND lower(btrim(decision)) IN ('pending', 'waiting', '', 'approve', 'approved', 'reject', 'rejected',
                                    'deny', 'denied', 'cancel', 'cancelled', 'canceled');
  GET DIAGNOSTICS v_mapped = ROW_COUNT;

  SELECT string_agg(DISTINCT quote_literal(decision), ', ') INTO v_bad
    FROM public.request_approvals
   WHERE decision IS NOT NULL AND decision NOT IN ('approved', 'rejected', 'cancelled', 'superseded');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'request_approvals 115: decision values this migration cannot map: %. Map them by hand, then run it again.', v_bad;
  END IF;
  SELECT string_agg(DISTINCT quote_literal(decided_as), ', ') INTO v_bad
    FROM public.request_approvals
   WHERE decided_as IS NOT NULL
     AND decided_as NOT IN ('manager', 'owner', 'it', 'stand_in', 'it_override', 'admin_override');
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'request_approvals 115: decided_as values this migration cannot map: %. Map them by hand, then run it again.', v_bad;
  END IF;

  -- Undecided rows from before 115 are not steps of this model.
  UPDATE public.request_approvals
     SET decision = 'superseded',
         decision_notes = COALESCE(decision_notes || ' ', '') || '[Superseded by migration 115: an undecided row from before approval steps were recorded.]'
   WHERE decision IS NULL AND approver_kind IS NULL;
  GET DIAGNOSTICS v_legacy = ROW_COUNT;

  -- At most one undecided row per request: the newest stays.
  WITH ranked AS (
    SELECT id, row_number() OVER (PARTITION BY request_id ORDER BY created_at DESC, id DESC) AS n
      FROM public.request_approvals WHERE decision IS NULL
  )
  UPDATE public.request_approvals ra
     SET decision = 'superseded',
         decision_notes = COALESCE(ra.decision_notes || ' ', '') || '[Superseded by migration 115: a newer undecided step of the same request was kept.]'
    FROM ranked r WHERE ra.id = r.id AND r.n > 1;
  GET DIAGNOSTICS v_dupes = ROW_COUNT;

  IF v_mapped + v_legacy + v_dupes > 0 THEN
    RAISE NOTICE 'request_approvals: decisions mapped=%, undecided rows from before 115 superseded=%, extra undecided rows superseded=%',
      v_mapped, v_legacy, v_dupes;
  END IF;
END $$;

-- Rows from before 115: the approver decided, and decided_as says as what.
UPDATE public.request_approvals SET decided_by = approver_id
 WHERE decided_by IS NULL AND decided_at IS NOT NULL AND approver_id IS NOT NULL;
UPDATE public.request_approvals
   SET approver_kind = CASE WHEN decided_as = 'it' THEN 'it' ELSE 'owner' END
 WHERE approver_kind IS NULL AND decided_as IN ('owner', 'it', 'admin_override');

ALTER TABLE public.request_approvals DROP CONSTRAINT IF EXISTS request_approvals_approver_kind_check;
ALTER TABLE public.request_approvals ADD CONSTRAINT request_approvals_approver_kind_check
  CHECK (approver_kind IS NULL OR approver_kind IN ('manager', 'owner', 'it'));
ALTER TABLE public.request_approvals DROP CONSTRAINT IF EXISTS request_approvals_approver_check;
ALTER TABLE public.request_approvals ADD CONSTRAINT request_approvals_approver_check
  CHECK (approver_id IS NOT NULL OR approver_kind = 'it');
ALTER TABLE public.request_approvals DROP CONSTRAINT IF EXISTS request_approvals_decided_as_check;
ALTER TABLE public.request_approvals ADD CONSTRAINT request_approvals_decided_as_check
  CHECK (decided_as IS NULL OR decided_as IN ('manager', 'owner', 'it', 'stand_in', 'it_override', 'admin_override'));
ALTER TABLE public.request_approvals ADD CONSTRAINT request_approvals_decision_check
  CHECK (decision IS NULL OR decision IN ('approved', 'rejected', 'cancelled', 'superseded'));

-- One waiting step per request.
CREATE UNIQUE INDEX IF NOT EXISTS request_approvals_one_waiting
  ON public.request_approvals (request_id) WHERE decision IS NULL;
-- Who decided: the approvals of one person, and the RESTRICT check on users.
CREATE INDEX IF NOT EXISTS request_approvals_decided_by_idx
  ON public.request_approvals (decided_by) WHERE decided_by IS NOT NULL;

COMMENT ON COLUMN public.request_approvals.approver_kind IS
  'manager, owner or it: whose step this is. Migration 115.';
COMMENT ON COLUMN public.request_approvals.approver_id IS
  'The person asked, recorded when the step starts; empty for an IT step. Migration 115.';
COMMENT ON COLUMN public.request_approvals.route_reason IS
  'Why this approver (lib/request-routing.ts ROUTE_REASONS), e.g. manager, service_owner, no_manager, self. Migration 115.';
COMMENT ON COLUMN public.request_approvals.decided_by IS
  'Who decided the step: the approver, their stand-in, or IT in their place. Migration 115.';
COMMENT ON COLUMN public.request_approvals.delegated_from IS
  'Set when a stand-in decided: the approver they stood in for (Settings > Delegation). Migration 115.';
COMMENT ON COLUMN public.request_approvals.decided_as IS
  'manager, owner, it, stand_in, or it_override (IT in place of the approver, reason in decision_notes). owner / it / admin_override on rows from 110. Migration 115.';

-- ---------------------------------------------------------------------------
-- 4. Cancelling needs a reason.
-- ---------------------------------------------------------------------------

ALTER TABLE public.service_requests ADD COLUMN IF NOT EXISTS cancel_reason text;
COMMENT ON COLUMN public.service_requests.cancel_reason IS
  'Why the request was cancelled (required since migration 115).';

ALTER TABLE public.service_requests ADD COLUMN IF NOT EXISTS approval_chain character varying(30);
ALTER TABLE public.service_requests DROP CONSTRAINT IF EXISTS service_requests_approval_chain_check;
ALTER TABLE public.service_requests ADD CONSTRAINT service_requests_approval_chain_check
  CHECK (approval_chain IS NULL OR approval_chain IN ('none', 'manager', 'service_owner', 'manager_then_owner', 'it'));
COMMENT ON COLUMN public.service_requests.approval_chain IS
  'The approval chain the request follows, fixed when it is submitted: the catalog item''s, else its service''s, else the organization default. Later changes to any of them do not change it. Migration 115.';

-- Requests waiting for approval follow the chain they would follow today.
UPDATE public.service_requests sr
   SET approval_chain = COALESCE(
         ci.approval_chain,
         svc.approval_chain,
         CASE WHEN org.settings ->> 'request_approval_chain'
                   IN ('none', 'manager', 'service_owner', 'manager_then_owner', 'it')
              THEN org.settings ->> 'request_approval_chain' END,
         'service_owner')
  FROM public.catalog_items ci
  JOIN public.organizations org ON org.id = ci.organization_id
  LEFT JOIN public.applications app
         ON app.id = ci.application_id AND app.organization_id = ci.organization_id
  LEFT JOIN public.services svc
         ON svc.id = app.service_id AND svc.organization_id = ci.organization_id
 WHERE ci.id = sr.catalog_item_id
   AND sr.status = 'pending_approval' AND sr.approval_chain IS NULL;

-- ---------------------------------------------------------------------------
-- 5. Waiting requests get their current step, resolved once.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_waiting bigint;
  v_added   bigint;
  v_left    bigint;
BEGIN
  SELECT count(*) INTO v_waiting FROM public.service_requests sr
   WHERE sr.status = 'pending_approval'
     AND NOT EXISTS (SELECT 1 FROM public.request_approvals ra WHERE ra.request_id = sr.id AND ra.decision IS NULL);

  DROP TABLE IF EXISTS m115_steps;
  CREATE TEMP TABLE m115_steps ON COMMIT DROP AS
  WITH pend AS (
    SELECT sr.id AS request_id, sr.organization_id AS org_id, sr.requester_id,
           ci.id AS ci_id, svc.id AS svc_id, org.settings,
           sr.approval_chain AS chain,
           (SELECT count(*) FROM public.request_approvals ra
             WHERE ra.request_id = sr.id AND ra.decision = 'approved')::int AS done
      FROM public.service_requests sr
      JOIN public.catalog_items ci ON ci.id = sr.catalog_item_id
      JOIN public.organizations org ON org.id = sr.organization_id
      LEFT JOIN public.applications app
             ON app.id = ci.application_id AND app.organization_id = ci.organization_id
      LEFT JOIN public.services svc
             ON svc.id = app.service_id AND svc.organization_id = ci.organization_id
     WHERE sr.status = 'pending_approval'
       AND NOT EXISTS (SELECT 1 FROM public.request_approvals ra WHERE ra.request_id = sr.id AND ra.decision IS NULL)
  ), facts AS (
    SELECT p.*,
           (CASE p.chain
              WHEN 'manager' THEN ARRAY['manager']
              WHEN 'service_owner' THEN ARRAY['owner']
              WHEN 'manager_then_owner' THEN ARRAY['manager', 'owner']
              ELSE ARRAY['it'] END)[p.done + 1] AS step_kind,
           mgr.reports_to_id AS manager_contact_id,
           mgr.user_id AS manager_user_id,
           own.user_id AS owner_user_id,
           own.contact_id AS owner_contact_id,
           own.source AS owner_source,
           -- With service_owner off the owner role is off (the catalog item
           -- owner alone does not decide a service's requests: 110's rule).
           NOT ((jsonb_typeof(p.settings -> 'people_roles_tracked') IS DISTINCT FROM 'array')
                OR (p.settings -> 'people_roles_tracked') @> '"service_owner"'::jsonb) AS owner_role_off
      FROM pend p
      LEFT JOIN LATERAL (
        SELECT rc.reports_to_id,
               (SELECT u.id FROM public.contacts mc
                  JOIN public.users u ON u.contact_id = mc.id AND u.organization_id = p.org_id
                                     AND u.status = 'active' AND u.disabled_at IS NULL
                 WHERE mc.id = rc.reports_to_id AND COALESCE(mc.is_deleted, false) = false
                 ORDER BY u.created_at, u.id LIMIT 1) AS user_id
          FROM public.contacts rc WHERE rc.id = p.requester_id
      ) mgr ON true
      LEFT JOIN LATERAL (
        SELECT u.id AS user_id, o.source, o.contact_id
          FROM (
            SELECT 1 AS rank, 'catalog_item'::text AS source, il.b_id AS contact_id
              FROM public.item_links il
             WHERE il.organization_id = p.org_id AND il.a_type = 'catalog_item'
               AND il.a_id = p.ci_id AND il.b_type = 'contact' AND il.role = 'catalog_item_owner'
               AND (jsonb_typeof(p.settings -> 'people_roles_tracked') IS DISTINCT FROM 'array'
                    OR (p.settings -> 'people_roles_tracked') @> '"catalog_item_owner"'::jsonb)
            UNION ALL
            SELECT 2, 'service', il.a_id
              FROM public.item_links il
             WHERE il.organization_id = p.org_id AND il.b_type = 'service'
               AND il.b_id = p.svc_id AND il.a_type = 'contact' AND il.role = 'service_owner'
               AND (jsonb_typeof(p.settings -> 'people_roles_tracked') IS DISTINCT FROM 'array'
                    OR (p.settings -> 'people_roles_tracked') @> '"service_owner"'::jsonb)
          ) o
          JOIN public.contacts c ON c.id = o.contact_id AND COALESCE(c.is_deleted, false) = false
          JOIN public.users u ON u.contact_id = c.id AND u.organization_id = p.org_id
                             AND u.status = 'active' AND u.disabled_at IS NULL
         ORDER BY o.rank, u.created_at, u.id
         LIMIT 1
      ) own ON true
  ), resolved AS (
    SELECT f.request_id, f.org_id, f.done,
           CASE
             WHEN f.step_kind = 'manager' THEN
               CASE WHEN f.manager_contact_id IS NULL THEN 'it'
                    WHEN f.manager_contact_id = f.requester_id THEN 'it'
                    WHEN f.manager_user_id IS NULL THEN 'it'
                    ELSE 'manager' END
             WHEN f.step_kind = 'owner' THEN
               CASE WHEN f.owner_user_id IS NULL OR f.owner_contact_id = f.requester_id THEN 'it'
                    ELSE 'owner' END
             ELSE 'it' END AS approver_kind,
           CASE
             WHEN f.step_kind = 'manager' AND f.manager_user_id IS NOT NULL
                  AND f.manager_contact_id IS DISTINCT FROM f.requester_id THEN f.manager_user_id
             WHEN f.step_kind = 'owner' AND f.owner_user_id IS NOT NULL
                  AND f.owner_contact_id IS DISTINCT FROM f.requester_id THEN f.owner_user_id
           END AS approver_id,
           CASE
             WHEN f.step_kind = 'manager' THEN
               CASE WHEN f.manager_contact_id IS NULL THEN 'no_manager'
                    WHEN f.manager_contact_id = f.requester_id THEN 'self'
                    WHEN f.manager_user_id IS NULL THEN 'manager_left'
                    WHEN f.chain = 'manager_then_owner' AND f.manager_user_id = f.owner_user_id THEN 'manager_is_owner'
                    ELSE 'manager' END
             WHEN f.step_kind = 'owner' THEN
               CASE WHEN f.owner_user_id IS NULL AND f.owner_role_off THEN 'owner_role_off'
                    WHEN f.owner_user_id IS NULL THEN 'no_owner'
                    WHEN f.owner_contact_id = f.requester_id THEN 'self'
                    WHEN f.owner_source = 'catalog_item' THEN 'catalog_item_owner'
                    ELSE 'service_owner' END
             ELSE 'it_setting' END AS route_reason
      FROM facts f
  )
  SELECT * FROM resolved;

  INSERT INTO public.request_approvals (request_id, step_order, approver_kind, approver_id, route_reason)
  SELECT request_id, done + 1, approver_kind, approver_id, route_reason FROM m115_steps;
  GET DIAGNOSTICS v_added = ROW_COUNT;

  SELECT count(*) INTO v_left FROM public.service_requests sr
   WHERE sr.status = 'pending_approval'
     AND NOT EXISTS (SELECT 1 FROM public.request_approvals ra WHERE ra.request_id = sr.id AND ra.decision IS NULL);
  IF v_added <> v_waiting OR v_left <> 0 THEN
    RAISE EXCEPTION 'requests 115: % requests waited without a step; added %, % still without', v_waiting, v_added, v_left;
  END IF;
  RAISE NOTICE 'requests: waiting requests given their current step=%', v_added;

  INSERT INTO public.audit_log (organization_id, actor_type, action, action_category,
                                entity_type, new_values, success)
  SELECT o.id, 'system', 'service_request_steps_recorded', 'update', 'service_request',
         jsonb_build_object(
           'migration', '115_approval_chain',
           'steps', (SELECT count(*) FROM m115_steps m WHERE m.org_id = o.id),
           'to_it', (SELECT count(*) FROM m115_steps m WHERE m.org_id = o.id AND m.approver_kind = 'it')),
         true
    FROM public.organizations o
   WHERE EXISTS (SELECT 1 FROM m115_steps m WHERE m.org_id = o.id);
END $$;

-- catalog_items.requires_approval is gone: approval_chain says it.
ALTER TABLE public.catalog_items DROP COLUMN IF EXISTS requires_approval;

-- ---------------------------------------------------------------------------
-- 7. contacts.reports_to_id: no self, no loop, a current contact of the
--    same organization.
-- ---------------------------------------------------------------------------

-- Reporting lines that break the rule, counted (no names): contacts who are
-- their own manager, contacts in a loop, contacts whose manager is in
-- another organization. Raises when any count is not zero.
CREATE OR REPLACE FUNCTION public.contacts_reporting_check() RETURNS void
  LANGUAGE plpgsql AS $fn$
DECLARE
  v_self  bigint;
  v_loops bigint;
  v_cross bigint;
BEGIN
  SELECT count(*) INTO v_self FROM public.contacts WHERE reports_to_id = id;
  WITH RECURSIVE up AS (
    SELECT c.id AS start_id, c.reports_to_id AS cur, 1 AS depth
      FROM public.contacts c WHERE c.reports_to_id IS NOT NULL AND c.reports_to_id <> c.id
    UNION ALL
    SELECT up.start_id, m.reports_to_id, up.depth + 1
      FROM up JOIN public.contacts m ON m.id = up.cur
     WHERE m.reports_to_id IS NOT NULL AND up.cur <> up.start_id AND up.depth < 100
  )
  SELECT count(DISTINCT start_id) INTO v_loops FROM up WHERE cur = start_id;
  SELECT count(*) INTO v_cross FROM public.contacts c JOIN public.contacts m ON m.id = c.reports_to_id
   WHERE m.organization_id <> c.organization_id;
  IF v_self + v_loops + v_cross > 0 THEN
    RAISE EXCEPTION 'contacts: reporting lines to fix first: % contacts are their own manager, % are in a reporting loop, % have a manager in another organization. Fix them (Contacts > Manager), then run migration 115 again.',
      v_self, v_loops, v_cross;
  END IF;
END $fn$;
COMMENT ON FUNCTION public.contacts_reporting_check() IS
  'Raises with counts (no names) when a contact is their own manager, in a reporting loop, or has a manager in another organization (migration 115).';

SELECT public.contacts_reporting_check();

CREATE OR REPLACE FUNCTION public.contacts_reports_to_check() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  v_mgr   public.contacts%ROWTYPE;
  v_cur   uuid;
  v_depth int := 0;
BEGIN
  IF NEW.reports_to_id IS NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.reports_to_id = NEW.id THEN
    RAISE EXCEPTION 'A person cannot be their own manager'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
  END IF;
  -- One reporting-line change per organization at a time, so two changes
  -- made at once cannot close a loop between them.
  PERFORM pg_advisory_xact_lock(hashtext('contacts_reports_to:' || NEW.organization_id::text));
  SELECT * INTO v_mgr FROM public.contacts WHERE id = NEW.reports_to_id;
  -- A new manager must be a current contact of the same organization. An
  -- unchanged one is not checked again (a manager deleted since stays
  -- recorded; approvals treat them as gone).
  IF TG_OP = 'INSERT' OR NEW.reports_to_id IS DISTINCT FROM OLD.reports_to_id THEN
    IF NOT FOUND OR v_mgr.organization_id IS DISTINCT FROM NEW.organization_id THEN
      RAISE EXCEPTION 'Manager not found in this organization'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
    END IF;
    IF COALESCE(v_mgr.is_deleted, false) THEN
      RAISE EXCEPTION 'That manager has been deleted; choose a current contact'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
    END IF;
  END IF;
  -- Walk up from the manager; reaching this person is a loop.
  v_cur := NEW.reports_to_id;
  WHILE v_cur IS NOT NULL AND v_depth < 100 LOOP
    IF v_cur = NEW.id THEN
      RAISE EXCEPTION 'That person reports to this one, so they cannot be their manager'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'contacts_reports_to_check';
    END IF;
    SELECT reports_to_id INTO v_cur FROM public.contacts WHERE id = v_cur;
    v_depth := v_depth + 1;
  END LOOP;
  RETURN NEW;
END $fn$;
COMMENT ON FUNCTION public.contacts_reports_to_check() IS
  'contacts.reports_to_id: not self, no loop, a current contact of the same organization (migration 115).';

DROP TRIGGER IF EXISTS contacts_reports_to_check ON public.contacts;
CREATE TRIGGER contacts_reports_to_check
  BEFORE INSERT OR UPDATE OF reports_to_id ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.contacts_reports_to_check();

\if :{?item_links_outer_txn}
\else
COMMIT;
\endif
