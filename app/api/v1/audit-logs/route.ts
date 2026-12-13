import { auth } from '@/lib/auth'
import { fetchActivity, clampDays } from '@/lib/activity-log'
import { getOrgId, getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { NextRequest, NextResponse } from 'next/server'
import { fail, pageOf, readListQuery, serverError } from '@/lib/api-reply'

/**
 * GET /api/v1/audit-logs?days=30: the activity log (core audit_logs with
 * names read from the directory), newest first, `limit` (default 200) and
 * `cursor`. Needs audit:read.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    // Authorization (audit 2026-07-23): the org-wide audit log is a reporting
    // surface (actor IPs, changed fields) — the reports:read permission required.
    const ctx = await getAuthContext(request)
    if (!ctx || !(await hasPermission(ctx.userId, 'audit:read'))) {
      return fail(403, 'forbidden', 'Requires the audit:read permission')
    }

    const q = readListQuery(request, 200)
    if (q instanceof NextResponse) return q
    const days = clampDays(new URL(request.url).searchParams.get('days'))

    // Newest first; the page's rows and one more, which says there is a next page.
    const entries = await fetchActivity(orgId, days, q.offset + q.limit + 1)

    return pageOf(entries, q)
  } catch (error) {
    console.error('Error fetching activity log:', error)
    return serverError('Failed to fetch activity log', error)
  }
}
