import { auditLogQuery } from '@obilabs/core'
import { fetchActivity } from '@/lib/activity-log'
import { requirePermission } from '@/lib/access'
import { NextRequest, NextResponse } from 'next/server'
import { badRequest, listReply, readListQuery, serverError } from '@/lib/api-reply'

/**
 * GET /api/v1/audit-logs: core audit_logs.list. The activity log, newest
 * first, with names read at read time (lib/activity-log.ts). Filters are
 * core's auditLogQuery: from, to, actor_type (account, api_key, provider,
 * system), actor_id, action, target_type, target_id, outcome; `limit`
 * (default 200) and `cursor`. Needs audit:read.
 */
export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'audit:read')
  if (ctx instanceof NextResponse) return ctx

  const parsed = auditLogQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams))
  if (!parsed.success) {
    return badRequest(
      'The query does not match this endpoint.',
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })),
    )
  }
  const q = readListQuery(request, 200)
  if (q instanceof NextResponse) return q
  const { cursor: _cursor, limit: _limit, ...filters } = parsed.data

  try {
    // The page's rows and one more, which says there is a next page.
    const rows = await fetchActivity(ctx.orgId, filters, q.limit + 1, q.offset)
    return listReply(rows, q)
  } catch (error) {
    console.error('Error fetching activity log:', error)
    return serverError('Failed to fetch activity log', error)
  }
}
