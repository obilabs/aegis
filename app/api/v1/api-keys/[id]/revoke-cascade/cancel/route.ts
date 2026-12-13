/**
 * POST /api/v1/api-keys/[id]/revoke-cascade/cancel
 *
 * Cancel a queued cascade during the 60-second undo window. Route
 * body: { queue_id }. If the queue row is state='queued', mark it
 * cancelled. If already committed/failed/cancelled, refuse with 409
 * so the UI can update its state accordingly.
 *
 * Admin-only.
 */

import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { z } from 'zod'
import { auth } from '@/lib/auth'
import { getOrgId } from '@/lib/org'
import { pool } from '@/lib/db'
import { cancelCascade } from '@/lib/cascade-revoke'
import { logAudit, getClientIp } from '@/lib/audit'
import { fail, ok } from '@/lib/api-reply'

const CancelSchema = z.object({
  queue_id: z.string().uuid(),
})

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session?.user) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }
  if (!(await isAdminRequest(request))) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  const { id: pairingKeyId } = await params
  const orgId = await getOrgId()

  const body = await request.json().catch(() => ({}))
  const parsed = CancelSchema.safeParse(body)
  if (!parsed.success) {
    return fail(400, 'invalid_request', 'queue_id is required (uuid)')
  }

  const result = await cancelCascade({
    queueId: parsed.data.queue_id,
    orgId,
  })

  if (result.cancelled) {
    const actor = await pool.query(
      `SELECT id FROM accounts WHERE id = $1 LIMIT 1`,
      [session.user.id],
    )
    const actorUserId = actor.rows[0]?.id
    if (actorUserId) {
      logAudit({
        orgId,
        userId: actorUserId,
        action: 'cascade_revoke.cancel',
        actionCategory: 'settings',
        entityType: 'api_key',
        entityId: pairingKeyId,
        newValues: { queue_id: parsed.data.queue_id },
        actorIp: getClientIp(request.headers),
      })
    }
    return ok({ cancelled: true, state: 'cancelled' })
  }

  return fail(409, 'conflict', `Cannot cancel — cascade is ${result.state}`, { cancelled: false, state: result.state })
}
