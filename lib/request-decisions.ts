/**
 * The approval chain of service requests, against the database (migrations
 * 110, 115). The rules are the pure functions in lib/request-routing.ts; this
 * module applies them to one request in a transaction:
 *
 *   submitRequest   creates the request and starts its first step (or, with
 *                   no approval, approves it)
 *   decideRequest   approves or rejects the waiting step; on approval the
 *                   next step starts, or the request is approved
 *   cancelRequest   cancels a request waiting for approval, with a reason
 *
 * The chain is fixed when the request is submitted
 * (service_requests.approval_chain). A step's approver is resolved when it
 * starts and written to request_approvals (approver_kind, approver_id,
 * route_reason); a waiting step keeps it. Each change, its request_approvals row, its audit row and
 * its in-app notifications commit together, or none of them does. Emails go
 * out after the commit (lib/notifications.ts). The caller creates the
 * fulfilment ticket when the outcome is 'approved'.
 */

import type { PoolClient } from 'pg'
import { pool } from '@/lib/db'
import { logAuditOnClient } from '@/lib/audit'
import type { UserPermissions } from '@/lib/permissions'
import { roleGrantsSql } from '@/lib/roles'
import { addNotifications, emailNotifications, type NewNotification } from '@/lib/notifications'
import {
  ROUTING_COLUMNS,
  ROUTING_JOIN,
  STAND_IN_ACTIVE,
  STEP_KIND_LABELS,
  decideStep,
  decisionSummary,
  isApprovalChain,
  mayCancel,
  nextStep,
  routeReasonText,
  routingFromRow,
  samePerson,
  type Person,
  type ApprovalChain,
  type DecidedAs,
  type ResolvedStep,
  type Routing,
  type StepFacts,
  type StepKind,
} from '@/lib/request-routing'
import { costLabel, type BillingPeriod } from '@/lib/services-display'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_REASON = 2000

/** A user's display name, for a users alias. */
const userName = (a: string) => `COALESCE(NULLIF(btrim(concat_ws(' ', ${a}.first_name, ${a}.last_name)), ''), ${a}.email)`

export interface RequestActor {
  userId: string
  orgId: string
  email: string
  perms: UserPermissions
  ip?: string | null
}

type Db = Pick<PoolClient, 'query'>

// ---------------------------------------------------------------------------
// Reading a request with everything its steps need
// ---------------------------------------------------------------------------

const REQUEST_SELECT = `
  SELECT sr.id, sr.request_number, sr.status, sr.requester_id, sr.organization_id,
         sr.approval_chain AS sr_approval_chain,
         ci.name AS item_name,
         (SELECT au.contact_id FROM users au WHERE au.id = $3::uuid) AS actor_contact_id,
         COALESCE(NULLIF(btrim(concat_ws(' ', rc.first_name, rc.last_name)), ''), rc.email) AS requester_name,
         (SELECT u.id FROM users u
           WHERE u.contact_id = sr.requester_id AND u.organization_id = sr.organization_id
           ORDER BY u.created_at, u.id LIMIT 1) AS requester_user_id,
         rc.reports_to_id AS manager_contact_id,
         mgr.user_id AS manager_user_id,
         mgr.name AS manager_name,
         ${ROUTING_COLUMNS}
    FROM service_requests sr
    JOIN catalog_items ci ON ci.id = sr.catalog_item_id
    LEFT JOIN contacts rc ON rc.id = sr.requester_id
    LEFT JOIN LATERAL (
      SELECT u.id AS user_id,
             COALESCE(NULLIF(btrim(concat_ws(' ', mc.first_name, mc.last_name)), ''), mc.email) AS name
        FROM contacts mc
        JOIN users u ON u.contact_id = mc.id AND u.organization_id = sr.organization_id
                    AND u.status = 'active' AND u.disabled_at IS NULL
       WHERE mc.id = rc.reports_to_id AND COALESCE(mc.is_deleted, false) = false
       ORDER BY u.created_at, u.id
       LIMIT 1
    ) mgr ON true
    ${ROUTING_JOIN}
   WHERE sr.id = $1 AND sr.organization_id = $2`

export interface RequestRow {
  id: string
  request_number: number
  status: string
  requester_id: string | null
  item_name: string
  sr_approval_chain: string | null
  actor_contact_id: string | null
  requester_name: string | null
  requester_user_id: string | null
  manager_contact_id: string | null
  manager_user_id: string | null
  manager_name: string | null
  [key: string]: unknown
}

/** One request, with `actorUserId`'s contact (actor_contact_id) to tell whether it is their own. */
async function loadRequest(db: Db, orgId: string, requestId: string, lock: boolean, actorUserId: string | null): Promise<RequestRow | null> {
  const res = await db.query(`${REQUEST_SELECT}${lock ? ' FOR UPDATE OF sr' : ''}`, [requestId, orgId, actorUserId])
  return (res.rows[0] as RequestRow) ?? null
}

/** The step facts of a request row: its requester, manager and owner. */
export function factsFromRow(row: RequestRow, routing: Routing): StepFacts {
  return {
    requesterUserId: row.requester_user_id,
    requesterContactId: row.requester_id,
    manager: {
      state: !row.manager_contact_id ? 'none' : row.manager_user_id ? 'ok' : 'left',
      userId: row.manager_user_id,
      name: row.manager_name,
      contactId: row.manager_contact_id,
    },
    owner: {
      userId: routing.ownerUserId,
      contactId: routing.ownerContactId,
      name: routing.ownerName,
      source: routing.ownerSource,
      roleOff: routing.ownerRoleOff,
    },
  }
}

/** The requester as the rules compare people. */
const requesterOf = (row: RequestRow): Person => ({ userId: row.requester_user_id, contactId: row.requester_id })

/**
 * The chain this request follows: the one recorded when it was submitted
 * (service_requests.approval_chain). A request without one (only while it
 * is being submitted) gets the current setting: the catalog item's own,
 * else its service's, else the organization default.
 */
export function requestChain(row: RequestRow, routing: Routing): ApprovalChain {
  if (isApprovalChain(row.sr_approval_chain)) return row.sr_approval_chain
  return routing.chain
}

export interface StepRow {
  id: string
  step_order: number | null
  approver_kind: StepKind | null
  approver_id: string | null
  approver_name: string | null
  route_reason: string | null
  decision: string | null
  decision_notes: string | null
  decided_at: string | null
  decided_as: string | null
  decided_by: string | null
  decided_by_name: string | null
  delegated_from: string | null
  delegated_from_name: string | null
  created_at: string
}

/** Every step of a request, oldest first. */
export async function listSteps(db: Db, requestId: string): Promise<StepRow[]> {
  const res = await db.query(
    `SELECT ra.id, ra.step_order, ra.approver_kind, ra.approver_id, ${userName('a')} AS approver_name,
            ra.route_reason, ra.decision, ra.decision_notes, ra.decided_at, ra.decided_as,
            ra.decided_by, ${userName('d')} AS decided_by_name,
            ra.delegated_from, ${userName('f')} AS delegated_from_name, ra.created_at
       FROM request_approvals ra
       LEFT JOIN users a ON a.id = ra.approver_id
       LEFT JOIN users d ON d.id = ra.decided_by
       LEFT JOIN users f ON f.id = ra.delegated_from
      WHERE ra.request_id = $1
      ORDER BY ra.created_at, ra.step_order NULLS FIRST, ra.id`,
    [requestId],
  )
  return res.rows as StepRow[]
}

/** The approver's stand-in right now (Settings > Delegation), or null. */
export async function activeStandIn(db: Db, orgId: string, approverUserId: string): Promise<{ userId: string; contactId: string | null; name: string } | null> {
  const res = await db.query(
    `SELECT dt.delegate_id AS user_id, u.contact_id, ${userName('u')} AS name
       FROM delegation_transfers dt
       JOIN users u ON u.id = dt.delegate_id AND u.organization_id = dt.organization_id
                   AND u.status = 'active' AND u.disabled_at IS NULL
      WHERE dt.organization_id = $1 AND dt.delegator_id = $2 AND ${STAND_IN_ACTIVE}
      ORDER BY dt.starts_at DESC, dt.created_at DESC
      LIMIT 1`,
    [orgId, approverUserId],
  )
  const r = res.rows[0]
  return r ? { userId: r.user_id, contactId: r.contact_id ?? null, name: r.name } : null
}

/** Is `userId` an active stand-in for `approverUserId` right now? */
export async function standsInFor(db: Db, orgId: string, userId: string, approverUserId: string | null): Promise<boolean> {
  if (!approverUserId || approverUserId === userId) return false
  const res = await db.query(
    `SELECT 1 FROM delegation_transfers dt
      WHERE dt.organization_id = $1 AND dt.delegator_id = $2 AND dt.delegate_id = $3 AND ${STAND_IN_ACTIVE}
      LIMIT 1`,
    [orgId, approverUserId, userId],
  )
  return res.rows.length > 0
}

/**
 * Everyone who decides an IT step of this request: active administrators
 * and roles with tickets:write, except the requester (any account of their contact).
 */
async function itUserIds(db: Db, orgId: string, requester: Person): Promise<string[]> {
  const res = await db.query(
    `SELECT u.id, u.contact_id FROM users u
       JOIN user_roles r ON r.id = u.role_id
      WHERE u.organization_id = $1 AND u.status = 'active' AND u.disabled_at IS NULL
        AND ${roleGrantsSql('r', 'tickets:write')}`,
    [orgId],
  )
  return res.rows
    .filter(r => !samePerson({ userId: r.id, contactId: r.contact_id ?? null }, requester))
    .map(r => r.id)
}

// ---------------------------------------------------------------------------
// Starting a step
// ---------------------------------------------------------------------------

const YOU_APPROVE: Partial<Record<string, string>> = {
  manager: 'You approve as their manager.',
  manager_is_owner: 'You approve as their manager and the owner, once.',
  service_owner: 'You approve as the service owner.',
  catalog_item_owner: 'You approve as the owner of this catalog item.',
}

const requestLabel = (row: RequestRow) => `REQ-${row.request_number} ${row.item_name}`
const requestLink = (row: RequestRow) => `/portal/requests/${row.id}`

/**
 * Record the step and tell whoever decides it: the approver (or their
 * stand-in, when they have one now), or IT other than the requester.
 */
async function startStep(db: Db, orgId: string, row: RequestRow, step: ResolvedStep & { stepOrder: number }): Promise<NewNotification[]> {
  await db.query(
    `INSERT INTO request_approvals (request_id, step_order, approver_kind, approver_id, route_reason)
     VALUES ($1, $2, $3, $4, $5)`,
    [row.id, step.stepOrder, step.kind, step.approverUserId, step.reason],
  )
  const who = row.requester_name?.trim() || 'Someone'
  const base = {
    orgId, type: 'approval_needed' as const,
    title: `Approval needed: ${requestLabel(row)}`,
    link: requestLink(row), entityType: 'service_request', entityId: row.id,
  }
  let notices: NewNotification[]
  if (step.kind === 'it') {
    const it = await itUserIds(db, orgId, requesterOf(row))
    notices = it.map(userId => ({ ...base, userId, message: `${who} asked for ${row.item_name}. ${routeReasonText(step.reason, null)}` }))
  } else {
    const standIn = await activeStandIn(db, orgId, step.approverUserId!)
    const to = standIn && !samePerson(standIn, requesterOf(row)) ? standIn : null
    notices = [{
      ...base,
      userId: to ? to.userId : step.approverUserId!,
      message: to
        ? `${who} asked for ${row.item_name}. You decide as stand-in for ${step.approverName || 'the approver'}.`
        : `${who} asked for ${row.item_name}. ${YOU_APPROVE[step.reason] ?? 'You decide this step.'}`,
    }]
  }
  return addNotifications(db, notices)
}

function requesterNotice(row: RequestRow, orgId: string, type: NewNotification['type'], title: string, message: string): NewNotification[] {
  if (!row.requester_user_id) return []
  return [{ orgId, userId: row.requester_user_id, type, title, message, link: requestLink(row), entityType: 'service_request', entityId: row.id }]
}

// ---------------------------------------------------------------------------
// Submitting
// ---------------------------------------------------------------------------

export type SubmitResult =
  | { ok: true; id: string; requestNumber: number; status: 'pending_approval' | 'approved' }
  | { ok: false; status: number; error: string }

/**
 * Create a service request for the requester's contact and start its first
 * step. With no approval (the catalog item needs none, or the chain is none)
 * it is approved at once; the caller then creates the fulfilment ticket.
 */
export async function submitRequest(input: {
  actor: RequestActor
  requesterContactId: string
  catalogItemId: string
  formResponses: unknown
  justification: string | null
}): Promise<SubmitResult> {
  const { actor } = input
  const client = await pool.connect()
  const notices: NewNotification[] = []
  try {
    await client.query('BEGIN')
    const ins = await client.query(
      `INSERT INTO service_requests (organization_id, requester_id, catalog_item_id, form_responses, justification, status, submitted_at)
       VALUES ($1, $2, $3, $4, $5, 'pending_approval', NOW())
       RETURNING id`,
      [actor.orgId, input.requesterContactId, input.catalogItemId, JSON.stringify(input.formResponses || {}), input.justification],
    )
    const row = (await loadRequest(client, actor.orgId, ins.rows[0].id, true, actor.userId))!
    const routing = routingFromRow(row)
    const chain = requestChain(row, routing)
    // The chain is fixed now: later changes to the service, the organization
    // default or the catalog item do not change a submitted request.
    await client.query(`UPDATE service_requests SET approval_chain = $2 WHERE id = $1`, [row.id, chain])
    row.sr_approval_chain = chain
    const first = nextStep(chain, null, factsFromRow(row, routing))
    if (first) {
      notices.push(...await startStep(client, actor.orgId, row, first))
    } else {
      await client.query(
        `UPDATE service_requests SET status = 'approved', approved_at = NOW(), updated_at = NOW() WHERE id = $1`,
        [row.id],
      )
    }
    await logAuditOnClient(client, {
      orgId: actor.orgId, userId: actor.userId, actorEmail: actor.email, actorIp: actor.ip ?? undefined,
      action: 'request.submit', actionCategory: 'create',
      entityType: 'service_request', entityId: row.id, entityName: requestLabel(row),
      newValues: {
        status: first ? 'pending_approval' : 'approved',
        approval_chain: chain,
        first_step: first ? { kind: first.kind, approver_user_id: first.approverUserId, reason: first.reason } : null,
      },
    })
    await client.query('COMMIT')
    await emailNotifications(notices)
    return { ok: true, id: row.id, requestNumber: row.request_number, status: first ? 'pending_approval' : 'approved' }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

// ---------------------------------------------------------------------------
// Deciding
// ---------------------------------------------------------------------------

export type DecisionResult =
  | { ok: true; decidedAs: DecidedAs; outcome: 'approved' | 'rejected' | 'waiting' }
  | { ok: false; status: number; error: string }

async function waitingStep(db: Db, requestId: string, lock: boolean): Promise<StepRow | null> {
  const res = await db.query(
    `SELECT ra.id, ra.step_order, ra.approver_kind, ra.approver_id, ${userName('a')} AS approver_name, ra.route_reason
       FROM request_approvals ra
       LEFT JOIN users a ON a.id = ra.approver_id
      WHERE ra.request_id = $1 AND ra.decision IS NULL
      ${lock ? 'FOR UPDATE OF ra' : ''}`,
    [requestId],
  )
  return (res.rows[0] as StepRow) ?? null
}

/** The steps of a request approved so far: the last one's place and who decided each. */
async function approvedSoFar(db: Db, requestId: string): Promise<{ stepOrder: number; decidedBy: (string | null)[] } | null> {
  const res = await db.query(
    `SELECT step_order, decided_by FROM request_approvals
      WHERE request_id = $1 AND decision = 'approved' ORDER BY step_order NULLS FIRST, decided_at`, [requestId])
  if (res.rows.length === 0) return null
  return {
    stepOrder: Math.max(...res.rows.map(r => r.step_order ?? 1)),
    decidedBy: res.rows.map(r => r.decided_by ?? null),
  }
}

/**
 * A request waiting for approval without a waiting step (written before
 * migration 115 ran, or in between): start its step now.
 */
async function ensureWaitingStep(db: Db, orgId: string, row: RequestRow): Promise<{ step: StepRow | null; notices: NewNotification[] }> {
  const existing = await waitingStep(db, row.id, true)
  if (existing) return { step: existing, notices: [] }
  const routing = routingFromRow(row)
  const done = await approvedSoFar(db, row.id)
  const step = nextStep(requestChain(row, routing), done, factsFromRow(row, routing))
    ?? { kind: 'it' as const, approverUserId: null, approverName: null, reason: 'it_setting' as const, stepOrder: (done?.stepOrder ?? 0) + 1 }
  const notices = await startStep(db, orgId, row, step)
  return { step: await waitingStep(db, row.id, true), notices }
}

/**
 * The audit action of a decision. A decision in someone else's place (a stand-in,
 * or IT overriding the waiting approver) carries that in its name.
 */
const DECISION_AUDIT_ACTION: Record<'approve' | 'reject', Record<DecidedAs, `${string}.${string}`>> = {
  approve: {
    manager: 'request.approve', owner: 'request.approve', it: 'request.approve',
    stand_in: 'request.approve.stand_in', it_override: 'request.approve.it_override',
  },
  reject: {
    manager: 'request.reject', owner: 'request.reject', it: 'request.reject',
    stand_in: 'request.reject.stand_in', it_override: 'request.reject.it_override',
  },
}

export async function decideRequest(input: {
  actor: RequestActor
  requestId: string
  decision: 'approve' | 'reject'
  reason?: unknown
}): Promise<DecisionResult> {
  const { actor, requestId, decision } = input
  if (!UUID_RE.test(requestId)) return { ok: false, status: 404, error: 'Request not found' }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (reason.length > MAX_REASON) return { ok: false, status: 400, error: `Reason longer than ${MAX_REASON} characters` }

  const client = await pool.connect()
  const notices: NewNotification[] = []
  try {
    await client.query('BEGIN')
    const refuse = async (status: number, error: string): Promise<DecisionResult> => {
      await client.query('ROLLBACK')
      return { ok: false, status, error }
    }
    const row = await loadRequest(client, actor.orgId, requestId, true, actor.userId)
    if (!row) return refuse(404, 'Request not found')
    if (row.status !== 'pending_approval') return refuse(400, 'Request is not pending approval')

    const ensured = await ensureWaitingStep(client, actor.orgId, row)
    notices.push(...ensured.notices)
    const step = ensured.step!
    const standsIn = step.approver_kind !== 'it'
      && await standsInFor(client, actor.orgId, actor.userId, step.approver_id)
    const d = decideStep(
      { kind: step.approver_kind ?? 'it', approverUserId: step.approver_id, approverName: step.approver_name },
      { userId: actor.userId, contactId: row.actor_contact_id, perms: actor.perms, standsIn },
      requesterOf(row),
    )
    if (!d.allowed) return refuse(403, d.error)
    if (decision === 'reject' && !reason) return refuse(400, 'Rejection reason is required')
    if (d.as === 'it_override' && !reason) {
      return refuse(400, `This step is waiting for ${step.approver_name || 'its approver'}. Give a reason to decide it in their place.`)
    }

    const updated = await client.query(
      `UPDATE request_approvals
          SET decision = $2, decision_notes = $3, decided_at = NOW(), decided_as = $4,
              decided_by = $5, delegated_from = $6
        WHERE id = $1 AND decision IS NULL`,
      [step.id, decision === 'approve' ? 'approved' : 'rejected', reason || null, d.as, actor.userId,
       d.as === 'stand_in' ? step.approver_id : null],
    )
    if (updated.rowCount !== 1) return refuse(409, 'This step was already decided. Reload the request.')

    let outcome: 'approved' | 'rejected' | 'waiting'
    let next: (ResolvedStep & { stepOrder: number }) | null = null
    if (decision === 'reject') {
      outcome = 'rejected'
      await client.query(
        `UPDATE service_requests
            SET status = 'rejected', rejected_by = $3, rejected_at = NOW(), rejection_reason = $4, updated_at = NOW()
          WHERE id = $1 AND organization_id = $2`,
        [requestId, actor.orgId, actor.userId, reason],
      )
      notices.push(...await addNotifications(client, requesterNotice(row, actor.orgId, 'request_rejected',
        `Request rejected: ${requestLabel(row)}`, `Your request for ${row.item_name} was rejected: ${reason}`)))
    } else {
      const routing = routingFromRow(row)
      next = nextStep(requestChain(row, routing), await approvedSoFar(client, requestId), factsFromRow(row, routing))
      if (next) {
        outcome = 'waiting'
        notices.push(...await startStep(client, actor.orgId, row, next))
      } else {
        outcome = 'approved'
        await client.query(
          `UPDATE service_requests
              SET status = 'approved', approved_by = $3, approved_at = NOW(), updated_at = NOW()
            WHERE id = $1 AND organization_id = $2`,
          [requestId, actor.orgId, actor.userId],
        )
        notices.push(...await addNotifications(client, requesterNotice(row, actor.orgId, 'request_approved',
          `Request approved: ${requestLabel(row)}`, `Your request for ${row.item_name} was approved. IT will fulfil it.`)))
      }
    }

    const summary = decisionSummary(decision, d.as, step.approver_name)
    await logAuditOnClient(client, {
      orgId: actor.orgId,
      userId: actor.userId,
      actorEmail: actor.email,
      actorIp: actor.ip ?? undefined,
      action: DECISION_AUDIT_ACTION[decision][d.as],
      actionCategory: 'update',
      entityType: 'service_request',
      entityId: requestId,
      entityName: requestLabel(row),
      oldValues: { status: 'pending_approval', step: step.step_order },
      newValues: {
        summary,
        status: outcome === 'waiting' ? 'pending_approval' : outcome,
        step: step.step_order,
        step_kind: step.approver_kind,
        approver_user_id: step.approver_id,
        approver_name: step.approver_name,
        decided_as: d.as,
        reason: reason || null,
        next_step: next ? { kind: next.kind, approver_user_id: next.approverUserId, reason: next.reason } : null,
      },
    })

    await client.query('COMMIT')
    await emailNotifications(notices)
    return { ok: true, decidedAs: d.as, outcome }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

// ---------------------------------------------------------------------------
// Cancelling
// ---------------------------------------------------------------------------

export const CANCEL_REFUSED =
  'Only the requester, their manager, an approver of this request, the service owner or IT can cancel it'

export async function cancelRequest(input: {
  actor: RequestActor
  requestId: string
  reason?: unknown
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { actor, requestId } = input
  if (!UUID_RE.test(requestId)) return { ok: false, status: 404, error: 'Request not found' }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (reason.length > MAX_REASON) return { ok: false, status: 400, error: `Reason longer than ${MAX_REASON} characters` }

  const client = await pool.connect()
  const notices: NewNotification[] = []
  try {
    await client.query('BEGIN')
    const refuse = async (status: number, error: string) => {
      await client.query('ROLLBACK')
      return { ok: false as const, status, error }
    }
    const row = await loadRequest(client, actor.orgId, requestId, true, actor.userId)
    if (!row) return refuse(404, 'Request not found')
    const routing = routingFromRow(row)
    const steps = await listSteps(client, requestId)
    const waiting = steps.find(s => s.decision === null) ?? null
    const standsIn = waiting ? await standsInFor(client, actor.orgId, actor.userId, waiting.approver_id) : false
    const allowed = standsIn || mayCancel({
      userId: actor.userId,
      contactId: row.actor_contact_id,
      perms: actor.perms,
      requesterUserId: row.requester_user_id,
      requesterContactId: row.requester_id,
      managerUserId: row.manager_user_id,
      ownerUserId: routing.ownerUserId,
      approverUserIds: steps.flatMap(s => [s.approver_id, s.decided_by, s.delegated_from]),
    })
    if (!allowed) {
      return actor.perms.ticketAccess === 'own' ? refuse(404, 'Request not found') : refuse(403, CANCEL_REFUSED)
    }
    if (row.status !== 'pending_approval') return refuse(400, 'Only a request waiting for approval can be cancelled')
    if (!reason) return refuse(400, 'Give a reason for cancelling')

    await client.query(
      `UPDATE service_requests
          SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3, cancel_reason = $4, updated_at = NOW()
        WHERE id = $1 AND organization_id = $2`,
      [requestId, actor.orgId, actor.userId, reason],
    )
    await client.query(
      `UPDATE request_approvals SET decision = 'cancelled', decided_at = NOW(), decided_by = $2
        WHERE request_id = $1 AND decision IS NULL`,
      [requestId, actor.userId],
    )
    if (!samePerson({ userId: actor.userId, contactId: row.actor_contact_id }, requesterOf(row))) {
      notices.push(...await addNotifications(client, requesterNotice(row, actor.orgId, 'request_cancelled',
        `Request cancelled: ${requestLabel(row)}`, `Your request for ${row.item_name} was cancelled: ${reason}`)))
    }
    await logAuditOnClient(client, {
      orgId: actor.orgId, userId: actor.userId, actorEmail: actor.email, actorIp: actor.ip ?? undefined,
      action: 'request.cancel', actionCategory: 'update',
      entityType: 'service_request', entityId: requestId, entityName: requestLabel(row),
      oldValues: { status: row.status },
      newValues: { status: 'cancelled', reason, waiting_step: waiting?.step_order ?? null },
    })
    await client.query('COMMIT')
    await emailNotifications(notices)
    return { ok: true }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

// ---------------------------------------------------------------------------
// What a reader sees
// ---------------------------------------------------------------------------

export interface OverrideWarning {
  /** Who IT stands in for. */
  inPlaceOf: string
  /** The step it skips. */
  skips: string[]
  /** What happens after an approval. */
  then: string
  /** License costs of the service, when known. */
  costs: string[]
}

/** The licence costs of a service, as shown in the override warning. */
async function serviceCosts(db: Db, orgId: string, serviceId: string | null): Promise<string[]> {
  if (!serviceId) return []
  const res = await db.query(
    `SELECT name, cost, currency_code, billing_period FROM service_licenses
      WHERE organization_id = $1 AND service_id = $2 AND is_active = true AND cost IS NOT NULL
        AND assigned_to = 'people'
      ORDER BY lower(name)`,
    [orgId, serviceId],
  )
  return res.rows.map(l => `${l.name}: ${costLabel(l.cost, l.currency_code, l.billing_period as BillingPeriod | null)}`)
}

export interface ApprovalView {
  row: RequestRow
  routing: Routing
  chain: ApprovalChain
  steps: StepRow[]
  waiting: StepRow | null
  /** What the request page says about the waiting step. */
  waitingText: string | null
  canDecide: boolean
  decideAs: DecidedAs | null
  /** Why the user may not decide (shown to IT and the requester). */
  decideError: string | null
  override: OverrideWarning | null
  canCancel: boolean
  /** The requester, their manager, an approver (past or waiting), the owner, a stand-in or IT. */
  involved: boolean
  isRequester: boolean
}

/** The approval state of one request as this user sees it, or null when not found. */
export async function approvalView(actor: RequestActor, requestId: string): Promise<ApprovalView | null> {
  if (!UUID_RE.test(requestId)) return null
  const row = await loadRequest(pool, actor.orgId, requestId, false, actor.userId)
  if (!row) return null
  const routing = routingFromRow(row)
  const chain = requestChain(row, routing)
  const me: Person = { userId: actor.userId, contactId: row.actor_contact_id }
  const steps = await listSteps(pool, requestId)
  const waiting = row.status === 'pending_approval' ? steps.find(s => s.decision === null) ?? null : null
  const standsIn = waiting && waiting.approver_kind !== 'it'
    ? await standsInFor(pool, actor.orgId, actor.userId, waiting.approver_id) : false
  const d = waiting
    ? decideStep({ kind: waiting.approver_kind ?? 'it', approverUserId: waiting.approver_id, approverName: waiting.approver_name },
      { userId: actor.userId, contactId: row.actor_contact_id, perms: actor.perms, standsIn }, requesterOf(row))
    : null
  let override: OverrideWarning | null = null
  if (waiting && d?.allowed && d.as === 'it_override') {
    const before = await approvedSoFar(pool, requestId)
    const after = nextStep(chain, {
      stepOrder: waiting.step_order ?? 1,
      decidedBy: [...(before?.decidedBy ?? []), actor.userId],
    }, factsFromRow(row, routing))
    override = {
      inPlaceOf: `${waiting.approver_name || 'the approver'} (${waiting.approver_kind === 'manager' ? 'the requester\'s manager' : 'the owner'})`,
      skips: [`${STEP_KIND_LABELS[waiting.approver_kind ?? 'it']} by ${waiting.approver_name || 'the approver'}`],
      then: after
        ? `${STEP_KIND_LABELS[after.kind]}: ${routeReasonText(after.reason, after.approverName)}`
        : 'The request is approved and goes to fulfilment.',
      costs: await serviceCosts(pool, actor.orgId, routing.serviceId),
    }
  }
  const isRequester = samePerson(me, requesterOf(row))
  const involved = standsIn || mayCancel({
    userId: actor.userId,
    contactId: row.actor_contact_id,
    perms: actor.perms,
    requesterUserId: row.requester_user_id,
    requesterContactId: row.requester_id,
    managerUserId: row.manager_user_id,
    ownerUserId: routing.ownerUserId,
    approverUserIds: steps.flatMap(s => [s.approver_id, s.decided_by, s.delegated_from]),
  })
  const canCancel = row.status === 'pending_approval' && involved
  let waitingText: string | null = null
  if (waiting) {
    waitingText = routeReasonText(waiting.route_reason, waiting.approver_name)
  }
  return {
    row, routing, chain, steps, waiting, waitingText,
    canDecide: d?.allowed === true,
    decideAs: d?.allowed ? d.as : null,
    decideError: d && !d.allowed ? d.error : null,
    override, canCancel, involved, isRequester,
  }
}

/**
 * Every request waiting for approval with its waiting step, and whether the
 * user stands in for the step's approver now. For the approvals list.
 */
export async function waitingRequests(actor: RequestActor) {
  const res = await pool.query(
    `SELECT sr.id, sr.request_number, sr.status, sr.priority,
            sr.form_responses, sr.justification, sr.submitted_at, sr.total_cost,
            ci.name AS item_name, ci.slug AS item_slug, ci.icon AS item_icon,
            (sr.approval_chain IS DISTINCT FROM 'none') AS requires_approval, ci.request_form, sr.requester_id,
            CONCAT(req.first_name, ' ', req.last_name) AS requester_name,
            req.email AS requester_email,
            COALESCE((SELECT d.name FROM departments d WHERE d.id = req.department_id), req.department_legacy) AS requester_department,
            req.title AS requester_title,
            (SELECT u.id FROM users u WHERE u.contact_id = sr.requester_id AND u.organization_id = sr.organization_id
              ORDER BY u.created_at, u.id LIMIT 1) AS requester_user_id,
            (SELECT me.contact_id FROM users me WHERE me.id = $2) AS actor_contact_id,
            ra.step_order, ra.approver_kind, ra.approver_id, ${userName('au')} AS approver_name, ra.route_reason,
            EXISTS (SELECT 1 FROM delegation_transfers dt
                     WHERE dt.organization_id = sr.organization_id AND dt.delegator_id = ra.approver_id
                       AND dt.delegate_id = $2 AND ${STAND_IN_ACTIVE}) AS stands_in,
            rr_svc.id AS rr_service_id, rr_svc.name AS rr_service_name, rr_app.name AS rr_application_name
       FROM service_requests sr
       JOIN catalog_items ci ON sr.catalog_item_id = ci.id
       JOIN request_approvals ra ON ra.request_id = sr.id AND ra.decision IS NULL
       LEFT JOIN users au ON au.id = ra.approver_id
       LEFT JOIN contacts req ON sr.requester_id = req.id
       LEFT JOIN applications rr_app ON rr_app.id = ci.application_id AND rr_app.organization_id = ci.organization_id
       LEFT JOIN services rr_svc ON rr_svc.id = rr_app.service_id AND rr_svc.organization_id = ci.organization_id
      WHERE sr.organization_id = $1 AND sr.status = 'pending_approval'
      ORDER BY sr.submitted_at ASC`,
    [actor.orgId, actor.userId],
  )
  return res.rows
}

/**
 * Tell the requester a seat was given for their request. After the seat is
 * committed; a failure here is logged and never undoes the seat.
 */
export async function notifySeatGiven(orgId: string, requestId: string, licenseName: string, serviceName: string): Promise<void> {
  try {
    const row = await loadRequest(pool, orgId, requestId, false, null)
    if (!row) return
    const notices = await addNotifications(pool, requesterNotice(row, orgId, 'seat_given',
      `Seat given: ${requestLabel(row)}`,
      `You have a seat on ${licenseName}${serviceName ? ` (${serviceName})` : ''} for your request for ${row.item_name}.`))
    await emailNotifications(notices)
  } catch (err) {
    console.error('[notifications] seat notice not written:', err)
  }
}
