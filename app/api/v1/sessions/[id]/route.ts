import { NextRequest, NextResponse } from 'next/server'
import { noContent, notFound, serverError } from '@/lib/api-reply'
import { requireUser } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { endOwnSession } from '@/lib/session-devices'

type Params = { params: Promise<{ id: string }> }

/**
 * DELETE /api/v1/sessions/{id}: core sessions.end. Signs one of the caller's
 * own devices out (core_end_session, kept as history). Another person's
 * session, or one already ended, is 404.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  try {
    if (!(await endOwnSession(pool, ctx.userId, id))) return notFound('Session not found')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'session.end', actionCategory: 'logout',
      entityType: 'session', entityId: ctx.userId, entityName: ctx.email,
      newValues: { current: id === ctx.sessionId }, actorIp: getClientIp(request.headers),
    })
    return noContent()
  } catch (error) {
    return serverError('Failed to end the session', error)
  }
}
