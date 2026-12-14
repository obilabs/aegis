import { NextRequest, NextResponse } from 'next/server'
import { forbidden, notFound, pageOf, readListQuery, serverError } from '@/lib/api-reply'
import { requireUser } from '@/lib/access'
import { pool } from '@/lib/db'
import { hasPermission } from '@/lib/permissions'
import { listLiveSessions } from '@/lib/session-devices'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * GET /api/v1/accounts/{id}/sessions: core accounts.sessions.list. An
 * account's live devices: your own, or anyone's with accounts:read.
 */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')
  if (id !== ctx.userId && !(await hasPermission(ctx.userId, 'accounts:read'))) {
    return forbidden('Requires the accounts:read permission')
  }
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const exists = await pool.query('SELECT 1 FROM accounts WHERE id = $1 AND organization_id = $2', [id, ctx.orgId])
    if (!exists.rows.length) return notFound('Account not found')
    return pageOf(await listLiveSessions(pool, id, ctx.orgId, ctx.sessionId ?? null), q)
  } catch (error) {
    return serverError('Failed to list the sessions', error)
  }
}
