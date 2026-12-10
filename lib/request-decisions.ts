/**
 * Approving and rejecting service requests (migration 110). The rules are in
 * lib/request-routing.ts; this applies them to one request in a transaction:
 * the status change, the request_approvals row and the audit row commit
 * together, or none of them does.
 */

import { pool } from '@/lib/db'
import { logAuditOnClient } from '@/lib/audit'
import type { UserPermissions } from '@/lib/permissions'
import {
  ROUTING_COLUMNS,
  ROUTING_JOIN,
  approverOf,
  decide,
  routingFromRow,
  type DecidedAs,
} from '@/lib/request-routing'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_REASON = 2000

export interface DecisionActor {
  userId: string
  orgId: string
  email: string
  perms: UserPermissions
  ip?: string | null
}

export type DecisionResult =
  | { ok: true; decidedAs: DecidedAs }
  | { ok: false; status: number; error: string }

export async function decideRequest(input: {
  actor: DecisionActor
  requestId: string
  decision: 'approve' | 'reject'
  reason?: unknown
}): Promise<DecisionResult> {
  const { actor, requestId, decision } = input
  if (!UUID_RE.test(requestId)) return { ok: false, status: 404, error: 'Request not found' }
  const reason = typeof input.reason === 'string' ? input.reason.trim() : ''
  if (reason.length > MAX_REASON) return { ok: false, status: 400, error: `Reason longer than ${MAX_REASON} characters` }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const found = await client.query(
      `SELECT sr.id, sr.request_number, sr.status, ci.name AS item_name, ${ROUTING_COLUMNS}
         FROM service_requests sr
         JOIN catalog_items ci ON ci.id = sr.catalog_item_id
         ${ROUTING_JOIN}
        WHERE sr.id = $1 AND sr.organization_id = $2
          FOR UPDATE OF sr`,
      [requestId, actor.orgId],
    )
    const row = found.rows[0]
    if (!row) {
      await client.query('ROLLBACK')
      return { ok: false, status: 404, error: 'Request not found' }
    }
    if (row.status !== 'pending_approval') {
      await client.query('ROLLBACK')
      return { ok: false, status: 400, error: 'Request is not pending approval' }
    }

    const routing = routingFromRow(row)
    const d = decide(routing, actor)
    if (!d.allowed) {
      await client.query('ROLLBACK')
      return { ok: false, status: 403, error: d.error }
    }
    if (decision === 'reject' && !reason) {
      await client.query('ROLLBACK')
      return { ok: false, status: 400, error: 'Rejection reason is required' }
    }
    if (d.as === 'admin_override' && !reason) {
      await client.query('ROLLBACK')
      const owner = approverOf(routing)
      return {
        ok: false, status: 400,
        error: `This request is waiting for ${owner.kind === 'owner' && owner.name ? owner.name : 'its owner'}. Give a reason to decide it in their place.`,
      }
    }

    if (decision === 'approve') {
      await client.query(
        `UPDATE service_requests
            SET status = 'approved', approved_by = $3, approved_at = NOW(), updated_at = NOW()
          WHERE id = $1 AND organization_id = $2`,
        [requestId, actor.orgId, actor.userId],
      )
    } else {
      await client.query(
        `UPDATE service_requests
            SET status = 'rejected', rejected_by = $3, rejected_at = NOW(),
                rejection_reason = $4, updated_at = NOW()
          WHERE id = $1 AND organization_id = $2`,
        [requestId, actor.orgId, actor.userId, reason],
      )
    }

    await client.query(
      `INSERT INTO request_approvals (request_id, approver_id, decision, decision_notes, decided_at, decided_as)
       VALUES ($1, $2, $3, $4, NOW(), $5)`,
      [requestId, actor.userId, decision === 'approve' ? 'approved' : 'rejected', reason || null, d.as],
    )

    const owner = approverOf(routing)
    await logAuditOnClient(client, {
      orgId: actor.orgId,
      userId: actor.userId,
      actorEmail: actor.email,
      actorIp: actor.ip ?? undefined,
      action: d.as === 'admin_override'
        ? `service_request_${decision === 'approve' ? 'approved' : 'rejected'}_admin_override`
        : `service_request_${decision === 'approve' ? 'approved' : 'rejected'}`,
      actionCategory: 'update',
      entityType: 'service_request',
      entityId: requestId,
      entityName: `REQ-${row.request_number} ${row.item_name}`,
      oldValues: { status: 'pending_approval' },
      newValues: {
        status: decision === 'approve' ? 'approved' : 'rejected',
        decided_as: d.as,
        reason: reason || null,
        request_handling: routing.handling,
        owner_user_id: owner.kind === 'owner' ? owner.userId : null,
      },
    })

    await client.query('COMMIT')
    return { ok: true, decidedAs: d.as }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
