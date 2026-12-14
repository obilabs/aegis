import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/lib/access'
import { logAudit, getClientIp } from '@/lib/audit'
import { fetchActivity, clampDays, toCsv } from '@/lib/activity-log'
import { fail, serverError } from '@/lib/api-reply'

/** Most rows one export returns; the file says so when it is cut short. */
const EXPORT_LIMIT = 50000

/**
 * GET /api/v1/audit-logs/export?days=30
 * The activity log for the period as CSV. Same rows as the Activity page, not
 * capped at what the page shows. Requires the reports:read permission, and the
 * export itself is recorded in the audit log.
 */
export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'audit:read')
  if (ctx instanceof NextResponse) return ctx
  const days = clampDays(new URL(request.url).searchParams.get('days'))
  try {
    const rows = await fetchActivity(ctx.orgId, days, EXPORT_LIMIT + 1)
    const truncated = rows.length > EXPORT_LIMIT
    const csv = toCsv(rows.slice(0, EXPORT_LIMIT))
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'audit_logs.export', actionCategory: 'export',
      entityType: 'audit_logs', entityName: `last ${days} days`,
      newValues: { days, rows: Math.min(rows.length, EXPORT_LIMIT), truncated },
      actorIp: getClientIp(request.headers),
    })
    const date = new Date().toISOString().slice(0, 10)
    return new NextResponse(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="aegis-activity-${days}d-${date}.csv"`,
        'Cache-Control': 'no-store',
        ...(truncated ? { 'X-Aegis-Truncated': String(EXPORT_LIMIT) } : {}),
      },
    })
  } catch (error) {
    console.error('Error exporting activity log:', error)
    return serverError('Failed to export activity log', error)
  }
}
