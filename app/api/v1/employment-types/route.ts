import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { listReply, readListQuery, serverError } from '@/lib/api-reply'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET /api/v1/employment-types: core's employment_types.list, the active
 * employment types (pickers and KB audience targeting). Staff only, as before.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const result = await pool.query(`
      SELECT id, name, description, is_active, created_at, updated_at
      FROM employment_types
      WHERE organization_id = $1 AND is_active = true
      ORDER BY name ASC, id
      LIMIT $2 OFFSET $3
    `, [ctx.orgId, q.limit + 1, q.offset])

    return listReply(result.rows, q)
  } catch (error) {
    console.error('Error fetching employment types:', error)
    return serverError('Failed to fetch employment types')
  }
}
