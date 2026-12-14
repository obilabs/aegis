import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { badRequest, listReply, readListQuery, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'

/** The statuses a picker may ask for: people who can sign in, or are invited to. */
const STATUSES = ['active', 'invited']

/**
 * GET /api/v1/accounts/names: the accounts staff pick from (assignee,
 * approver, delegate, contributor and buddy pickers). Staff. Each row is
 * id, person_id, name and email only; the account's status, 2FA, lock and
 * suspension details and last sign-in stay on GET /api/v1/accounts, which
 * needs accounts:read. Lists active accounts; `status=active,invited`
 * (repeatable, or comma-separated) adds invited ones. `assignable=true`
 * keeps the accounts whose roles see more than their own tickets.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const url = new URL(request.url)
  const asked = url.searchParams.getAll('status').flatMap(s => s.split(',')).map(s => s.trim()).filter(Boolean)
  if (asked.some(s => !STATUSES.includes(s))) return badRequest(`status must be one of ${STATUSES.join(', ')}.`)
  const statuses = asked.length ? asked : ['active']
  const where = ['ac.organization_id = $1', 'ac.status = ANY($2::text[])']
  if (url.searchParams.get('assignable') === 'true') where.push(`aegis_account_ticket_access(ac.id) <> 'own'`)
  try {
    const r = await pool.query(
      `SELECT ac.id, ac.person_id, ac.name, ac.email FROM accounts ac WHERE ${where.join(' AND ')}
        ORDER BY lower(ac.name), ac.id LIMIT $3 OFFSET $4`,
      [ctx.orgId, statuses, q.limit + 1, q.offset],
    )
    return listReply(r.rows, q)
  } catch (error) {
    console.error('Error listing account names:', error)
    return serverError('Failed to list account names')
  }
}
