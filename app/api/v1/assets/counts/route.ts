import { NextRequest } from 'next/server'
import { asCoreError, badRequest, ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { requireScope } from '@/lib/require-scope'

/**
 * GET /api/v1/assets/counts?by=company: how many assets (not deleted) each
 * company has, for the companies list and page. Derived, so it is Aegis's,
 * beside core's companies list; it needs assets:read. Reply:
 * `{ by, counts: { <company id>: n } }`; a company with none is absent.
 */
export async function GET(request: NextRequest) {
  const scoped = await requireScope(request, 'assets:read')
  if (scoped instanceof Response) return asCoreError(scoped)
  const by = new URL(request.url).searchParams.get('by')
  if (by !== 'company') return badRequest('by must be company.')
  try {
    const r = await pool.query(
      `SELECT a.company_id AS id, count(*)::int AS n FROM assets a
        WHERE a.organization_id = $1 AND a.is_deleted = false AND a.company_id IS NOT NULL
        GROUP BY a.company_id`,
      [scoped.orgId],
    )
    const counts: Record<string, number> = {}
    for (const row of r.rows) counts[row.id] = row.n
    return ok({ by, counts })
  } catch (error) {
    console.error('Error counting assets:', error)
    return serverError('Failed to count assets')
  }
}
