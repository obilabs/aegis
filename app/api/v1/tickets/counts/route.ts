import { ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { ticketAccessFor, ticketCaller } from '@/lib/ticket-list'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Ticket counts by status and by category for the filter badges, over the
 * tickets the caller may see: the same ticket access as the list, so a count
 * never reveals a ticket the caller cannot open.
 */
export async function GET(request: NextRequest) {
  const ctx = await ticketCaller(request, 'tickets:read')
  if (ctx instanceof NextResponse) return ctx
  try {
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
