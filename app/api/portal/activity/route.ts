import { auth } from '@/lib/auth'
import { fetchActivity, clampDays } from '@/lib/activity-log'
import { getOrgId, getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()

    // Authorization (audit 2026-07-23): the org-wide audit log is a reporting
    // surface (actor IPs, changed fields) — the reports:read permission required.
    const ctx = await getAuthContext(request)
    if (!ctx || !(await hasPermission(ctx.userId, 'audit:read'))) {
      return NextResponse.json({ error: 'Requires the audit:read permission' }, { status: 403 })
    }

    const { searchParams } = new URL(request.url)
    const days = clampDays(searchParams.get('days'))
    const limit = Math.min(parseInt(searchParams.get('limit') || '200', 10), 500)

    const entries = await fetchActivity(orgId, days, limit)

    return NextResponse.json({ entries })
  } catch (error) {
    console.error('Error fetching activity log:', error)
    return NextResponse.json({ error: 'Failed to fetch activity log' }, { status: 500 })
  }
}
