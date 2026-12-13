import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { getOrgId } from '@/lib/org'
import { fail, pageOf, readListQuery } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    const result = await pool.query(
      `SELECT id, name, description, icon, color, display_order, parent_id, depth
       FROM ticket_categories
       WHERE organization_id = $1 AND is_active = true
       ORDER BY depth ASC, display_order ASC, name ASC`,
      [orgId]
    )

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching categories:', error)
    return fail(500, 'internal_error', 'Failed to fetch categories')
  }
}
