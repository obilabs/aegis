import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { listReply, readListQuery, serverError } from '@/lib/api-reply'
import { ACCOUNT_ROLE_SELECT } from '@/lib/account-changes'
import { pool } from '@/lib/db'

/**
 * GET /api/v1/accounts/roles: every role grant of the organization's
 * accounts (core accountRole rows), so a list of accounts shows their roles
 * in one request. Staff only, as the accounts list.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request, 500)
  if (q instanceof NextResponse) return q
  try {
    const r = await pool.query(
      `${ACCOUNT_ROLE_SELECT} JOIN accounts ac ON ac.id = ar.account_id
        WHERE ac.organization_id = $1 AND ac.status <> 'deleted'
        ORDER BY ar.account_id, lower(r.name), ar.role_id LIMIT $2 OFFSET $3`,
      [ctx.orgId, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing account roles:', error)
    return serverError('Failed to list account roles')
  }
}
