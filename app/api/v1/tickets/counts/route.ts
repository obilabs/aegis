import { actsAsAccount } from '@/lib/api-auth'
import { badRequest, forbidden, ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { getUserPermissions } from '@/lib/permissions'
import { canTriage } from '@/lib/roles'
import { ticketAccessFor, ticketCaller } from '@/lib/ticket-list'
import type { ApiAuthContext } from '@/lib/api-auth'
import { NextRequest, NextResponse } from 'next/server'

const PER = {
  person: 't.contact_id',
  company: 'pc.company_id',
} as const

/**
 * `?by=person|company`: tickets, open tickets and the latest ticket per
 * person (the ticket's contact) or per company (the contact's company), for
 * the people and companies lists. Counted over every ticket, so only a caller
 * who sees every ticket gets them: an administrator or all-ticket access (a
 * session or personal key), or an organization key. Reply:
 * `{ by, counts: { <id>: { tickets, open, last_ticket_at } } }`.
 */
async function countsPer(ctx: ApiAuthContext, by: keyof typeof PER): Promise<NextResponse> {
  if (actsAsAccount(ctx) && !canTriage(await getUserPermissions(ctx.userId))) {
    return forbidden('Counts per person or company need access to every ticket.')
  }
  const col = PER[by]
  const r = await pool.query(`
    SELECT ${col} AS id, COUNT(*)::int AS tickets,
           COUNT(*) FILTER (WHERE ts.base_status IS DISTINCT FROM 'closed')::int AS open,
           MAX(t.created_at) AS last_ticket_at
      FROM tickets t
      JOIN people pc ON pc.id = t.contact_id
      LEFT JOIN ticket_statuses ts ON ts.id = t.status_id
     WHERE t.organization_id = $1 AND ${col} IS NOT NULL
     GROUP BY ${col}
  `, [ctx.orgId])
  const counts: Record<string, { tickets: number; open: number; last_ticket_at: string | null }> = {}
  for (const row of r.rows) {
    counts[row.id] = { tickets: row.tickets, open: row.open, last_ticket_at: row.last_ticket_at ? new Date(row.last_ticket_at).toISOString() : null }
  }
  return ok({ by, counts })
}

/**
 * Ticket counts by status and by category for the filter badges, over the
 * tickets the caller may see: the same ticket access as the list, so a count
 * never reveals a ticket the caller cannot open.
 */
export async function GET(request: NextRequest) {
  const ctx = await ticketCaller(request, 'tickets:read')
  if (ctx instanceof NextResponse) return ctx
  const by = new URL(request.url).searchParams.get('by')
  if (by !== null && by !== 'person' && by !== 'company') return badRequest('by must be person or company.')
  try {
    if (by) return await countsPer(ctx, by)
    const access = await ticketAccessFor(ctx, 2)
    const where = `t.organization_id = $1${access.clause ? ` ${access.clause}` : ''}`
    const params = [ctx.orgId, ...access.params]
    const [byStatus, byCategory] = await Promise.all([
      pool.query(`
        SELECT ts.name as status, COUNT(*)::int as count
        FROM tickets t
        LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
        WHERE ${where}
        GROUP BY ts.name
      `, params),
      pool.query(`
        SELECT COALESCE(tc.name, 'Uncategorized') as category, COUNT(*)::int as count
        FROM tickets t
        LEFT JOIN ticket_categories tc ON t.category_id = tc.id
        WHERE ${where}
        GROUP BY tc.name
        ORDER BY count DESC
      `, params),
    ])
    const by_status: Record<string, number> = {}
    for (const r of byStatus.rows) by_status[r.status || 'Unknown'] = Number(r.count)
    const by_category: Record<string, number> = {}
    for (const r of byCategory.rows) by_category[r.category] = Number(r.count)
    const total = Object.values(by_status).reduce((a, b) => a + b, 0)
    return ok({ total, by_status, by_category })
  } catch (error) {
    console.error('Error counting tickets:', error)
    return serverError('Failed to count tickets')
  }
}
