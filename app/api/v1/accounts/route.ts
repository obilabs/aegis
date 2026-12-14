import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { badRequest, listReply, readListQuery, serverError } from '@/lib/api-reply'
import { ACCOUNT_COLUMNS } from '@/lib/account-changes'
import { pool } from '@/lib/db'

const STATUSES = ['invited', 'active', 'suspended', 'locked', 'deleted']

/**
 * GET /api/v1/accounts: core accounts.list, with accounts:read (like one
 * account, GET /api/v1/accounts/{id}): the rows carry status, 2FA, lock and
 * suspension details and the last sign-in. Pickers that need only names use
 * GET /api/v1/accounts/names (staff). Without `status` it lists
 * every account that is not deleted; `status=active` (repeatable, or
 * comma-separated) narrows it. `assignable=true` keeps the accounts whose
 * roles see more than their own tickets. Roles: GET /api/v1/accounts/roles.
 */
export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'accounts:read')
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const url = new URL(request.url)
  const statuses = url.searchParams.getAll('status').flatMap(s => s.split(',')).map(s => s.trim()).filter(Boolean)
  if (statuses.some(s => !STATUSES.includes(s))) return badRequest(`status must be one of ${STATUSES.join(', ')}.`)
  const where = ['ac.organization_id = $1']
  const values: unknown[] = [ctx.orgId]
  if (statuses.length) { values.push(statuses); where.push(`ac.status = ANY($${values.length}::text[])`) }
  else where.push(`ac.status <> 'deleted'`)
  if (url.searchParams.get('assignable') === 'true') where.push(`aegis_account_ticket_access(ac.id) <> 'own'`)
  try {
    const r = await pool.query(
      `SELECT ${ACCOUNT_COLUMNS} FROM accounts ac WHERE ${where.join(' AND ')}
        ORDER BY lower(ac.name), ac.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing accounts:', error)
    return serverError('Failed to list accounts')
  }
}
