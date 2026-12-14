import { NextRequest, NextResponse } from 'next/server'
import { ok, serverError } from '@/lib/api-reply'
import { requireUser } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { endAccountSessions } from '@/lib/session-devices'

/**
 * POST /api/v1/sessions/end-others: core sessions.end_others. Signs the
 * caller out everywhere but the device making the request.
 */
export async function POST(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const ended = await endAccountSessions(pool, ctx.userId, ctx.userId, ctx.sessionId ?? null)
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'session.end_others', actionCategory: 'logout',
      entityType: 'user', entityId: ctx.userId, entityName: ctx.email,
      newValues: { ended }, actorIp: getClientIp(request.headers),
    })
    return ok({ ended })
  } catch (error) {
    return serverError('Failed to end your other sessions', error)
  }
}
