import { auth } from '@/lib/auth'
import { requirePermission } from '@/lib/access'
import { pool } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { getOrgId } from '@/lib/org'
import { fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    const result = await pool.query(
      `SELECT id, name, description, icon, color, default_priority,
              requires_approval, is_active AS is_visible, description_template,
              required_fields, sla_response_minutes, sla_resolution_minutes,
              display_order, created_at, updated_at
       FROM ticket_types
       WHERE organization_id = $1
       ORDER BY display_order ASC, name ASC`,
      [orgId]
    )

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching ticket types:', error)
    return serverError('Failed to fetch ticket types', error)
  }
}
