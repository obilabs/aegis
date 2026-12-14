import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { auth } from '@/lib/auth'
import { query } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { fail, ok, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const guard = await requirePermission(request, 'reports:read')
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const params = request.nextUrl.searchParams
  const from = params.get('from') || new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0]
  const to = params.get('to') || new Date().toISOString().split('T')[0]

  try {
    // By status
    const byStatus = await query(
      `SELECT ts.name AS status, ts.base_status::text AS base_status, ts.color, COUNT(*)::int AS count
       FROM tickets t
       JOIN ticket_statuses ts ON t.status_id = ts.id
       WHERE t.organization_id = $1
         AND t.created_at >= $2 AND t.created_at <= ($3::date + interval '1 day')
       GROUP BY ts.name, ts.base_status, ts.color
       ORDER BY count DESC`,
      [orgId, from, to]
    )

    // By priority
    const byPriority = await query(
      `SELECT t.priority, COUNT(*)::int AS count
       FROM tickets t
       WHERE t.organization_id = $1
         AND t.created_at >= $2 AND t.created_at <= ($3::date + interval '1 day')
       GROUP BY t.priority
       ORDER BY count DESC`,
      [orgId, from, to]
    )

    // By type
    const byType = await query(
      `SELECT COALESCE(tt.name, 'Untyped') AS type, COUNT(*)::int AS count
       FROM tickets t
       LEFT JOIN ticket_types tt ON t.type_id = tt.id
       WHERE t.organization_id = $1
         AND t.created_at >= $2 AND t.created_at <= ($3::date + interval '1 day')
       GROUP BY tt.name
       ORDER BY count DESC`,
      [orgId, from, to]
    )

    // Totals
    const totals = await query(
      `SELECT
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE ts.base_status = 'open')::int AS open,
        COUNT(*) FILTER (WHERE ts.base_status = 'pending')::int AS pending,
        COUNT(*) FILTER (WHERE ts.base_status = 'closed')::int AS closed,
        ROUND(AVG(EXTRACT(EPOCH FROM (t.resolved_at - t.created_at)) / 3600)::numeric, 1) AS avg_resolution_hours
       FROM tickets t
       JOIN ticket_statuses ts ON t.status_id = ts.id
       WHERE t.organization_id = $1
         AND t.created_at >= $2 AND t.created_at <= ($3::date + interval '1 day')`,
      [orgId, from, to]
    )

    // Daily trend
    const dailyTrend = await query(
      `SELECT DATE(t.created_at) AS date, COUNT(*)::int AS created,
        COUNT(*) FILTER (WHERE t.resolved_at IS NOT NULL)::int AS resolved
       FROM tickets t
       WHERE t.organization_id = $1
         AND t.created_at >= $2 AND t.created_at <= ($3::date + interval '1 day')
       GROUP BY DATE(t.created_at)
       ORDER BY date`,
      [orgId, from, to]
    )

    return ok({
      report: {
        period: { from, to },
        totals: totals[0] || { total: 0, open: 0, pending: 0, closed: 0, avg_resolution_hours: null },
        byStatus,
        byPriority,
        byType,
        dailyTrend,
      },
    })
  } catch (error) {
    console.error('Failed to generate ticket summary:', error)
    return serverError('Report generation failed', error)
  }
}
