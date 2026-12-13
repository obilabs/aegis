import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { badRequest, ok, serverError } from '@/lib/api-reply'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET /api/v1/job-titles/counts?by=entitlements: how many entitlements each
 * job title has (Settings > Job Titles). Derived, so it is Aegis's, beside
 * core's job_titles.list; staff, as the list. Reply: `{ by, counts: { <id>: n } }`;
 * a job title with none is absent.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const by = new URL(request.url).searchParams.get('by')
  if (by !== 'entitlements') return badRequest('by must be entitlements.')
  try {
    const r = await pool.query(
      `SELECT job_title_id AS id, count(*)::int AS n FROM job_title_entitlements
        WHERE organization_id = $1 GROUP BY job_title_id`,
      [ctx.orgId],
    )
    const counts: Record<string, number> = {}
    for (const row of r.rows) counts[row.id] = row.n
    return ok({ by, counts })
  } catch (error) {
    console.error('Error counting entitlements:', error)
    return serverError('Failed to count entitlements', error)
  }
}
