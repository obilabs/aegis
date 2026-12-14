import { NextRequest, NextResponse } from 'next/server'
import { forbidden, notFound, ok, serverError } from '@/lib/api-reply'
import { requirePermission } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { endAccountSessions, isActorRefused } from '@/lib/session-devices'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/accounts/{id}/sessions/end-all: core accounts.sessions.end_all.
 * Signs a person out of every device. Needs accounts:write, and core's
 * target rule (only an owner acts on an owner, only an owner or admin on an
 * admin: core_may_act_on_account).
 */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')
  try {
    const target = await pool.query<{ email: string }>(
      `SELECT email FROM accounts WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`,
      [id, ctx.orgId],
    )
    if (!target.rows.length) return notFound('Account not found')
    const ended = await endAccountSessions(pool, id, ctx.userId, null)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'account.sessions_end', actionCategory: 'settings',
      entityType: 'user', entityId: id, entityName: target.rows[0].email,
      newValues: { ended }, actorIp: getClientIp(request.headers),
    })
    return ok({ ended })
  } catch (error) {
    if (isActorRefused(error)) return forbidden('You may not end this person’s sessions')
    return serverError('Failed to end the sessions', error)
  }
}
