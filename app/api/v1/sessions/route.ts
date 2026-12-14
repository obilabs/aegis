import { NextRequest, NextResponse } from 'next/server'
import { readListQuery, pageOf, serverError } from '@/lib/api-reply'
import { requireUser } from '@/lib/access'
import { pool } from '@/lib/db'
import { listLiveSessions } from '@/lib/session-devices'

/**
 * GET /api/v1/sessions: core sessions.list. The caller's own devices: every
 * live session of their account, `is_current` on the one making the request.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    return pageOf(await listLiveSessions(pool, ctx.userId, ctx.orgId, ctx.sessionId ?? null), q)
  } catch (error) {
    return serverError('Failed to list your sessions', error)
  }
}
