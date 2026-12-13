import { NextRequest, NextResponse } from 'next/server'
import { created, forbidden, notFound, readCoreBody, serverError, unauthorized, listReply, readListQuery } from '@/lib/api-reply'
import { ACCOUNT_ROLE_SELECT, changeAccount, isRefusal } from '@/lib/account-changes'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { requirePermission } from '@/lib/access'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** GET /api/v1/accounts/{id}/roles: core accounts.roles.list. Your own, or with accounts:read. */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await getAuthContext(request)
  if (!ctx) return unauthorized()
  const { id } = await params
  if (id !== ctx.userId && !(await hasPermission(ctx.userId, 'accounts:read'))) {
    return forbidden('Requires the accounts:read permission')
  }
  if (!UUID.test(id)) return notFound('Account not found')
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const r = await pool.query(
      `${ACCOUNT_ROLE_SELECT} JOIN accounts ac ON ac.id = ar.account_id
        WHERE ar.account_id = $1 AND ac.organization_id = $2
        ORDER BY lower(r.name), ar.role_id LIMIT $3 OFFSET $4`,
      [id, ctx.orgId, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing account roles:', error)
    return serverError('Failed to list roles')
  }
}

/**
 * POST /api/v1/accounts/{id}/roles: core accounts.roles.grant. Needs
 * accounts:write, and the role-grant rules (lib/account-changes.ts).
 */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')
  const body = await readCoreBody(request, 'accounts.roles.grant')
  if (body instanceof NextResponse) return body
  try {
    const done = await changeAccount(request, ctx, id, { kind: 'grant', roleId: body.role_id })
    if (isRefusal(done)) return done
    const row = await pool.query(`${ACCOUNT_ROLE_SELECT} WHERE ar.account_id = $1 AND ar.role_id = $2`, [id, body.role_id])
    return created(row.rows[0])
  } catch (error) {
    console.error('Error granting role:', error)
    return serverError('Failed to grant the role')
  }
}
