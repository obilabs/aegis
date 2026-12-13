import { NextRequest } from 'next/server'
import { asCoreError, badRequest, ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { requireScope } from '@/lib/require-scope'

const BY = {
  company: 'p.company_id',
  department: 'p.department_id',
} as const

/**
 * GET /api/v1/people/counts?by=company|department: how many current people
 * each company or department has (the companies list, Settings >
 * Departments). Derived, so it is Aegis's, beside core's people.list; same
 * permission (people:read). Reply: `{ by, counts: { <id>: n } }`; an id
 * with nobody is absent.
 */
export async function GET(request: NextRequest) {
  const scoped = await requireScope(request, 'people:read')
  if (scoped instanceof Response) return asCoreError(scoped)
  const by = new URL(request.url).searchParams.get('by')
  if (by !== 'company' && by !== 'department') return badRequest('by must be company or department.')
  try {
    const col = BY[by]
    const r = await pool.query(
      `SELECT ${col} AS id, count(*)::int AS n FROM people p
        WHERE p.organization_id = $1 AND p.deleted_at IS NULL AND ${col} IS NOT NULL
        GROUP BY ${col}`,
      [scoped.orgId],
    )
    const counts: Record<string, number> = {}
    for (const row of r.rows) counts[row.id] = row.n
    return ok({ by, counts })
  } catch (error) {
    console.error('Error counting people:', error)
    return serverError('Failed to count people')
  }
}
