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
 * account's live devices: your own, or, with accounts:read, those of an
 * account you may act on (core_may_act_on_account: only an owner sees an
 * owner's devices, only an owner or admin an admin's).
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
    if (id !== ctx.userId) {
      const may = await pool.query<{ ok: boolean }>('SELECT core_may_act_on_account($1, $2) AS ok', [ctx.userId, id])
      if (!may.rows[0]?.ok) return forbidden('You may not see this person’s devices')
    }
    return pageOf(await listLiveSessions(pool, id, ctx.orgId, ctx.sessionId ?? null), q)
  } catch (error) {
    return serverError('Failed to list the sessions', error)
  }
}
