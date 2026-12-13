import { auth } from '@/lib/auth'
import { isAdminRequest } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    // Check admin role
    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Forbidden')
    }

    const result = await pool.query(
      `SELECT id, entity_type, retention_mode, retention_days, exempt_if_closed, created_at, updated_at
       FROM data_retention_policies
       WHERE organization_id = $1
       ORDER BY entity_type`,
      [orgId]
    )

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching retention policies:', error)
    return serverError('Failed to fetch retention policies', error)
  }
}
