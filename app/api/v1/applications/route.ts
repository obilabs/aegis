import { requireUser } from '@/lib/access'
import { pool } from '@/lib/db'
import { NextRequest, NextResponse } from 'next/server'
import { pageOf, readListQuery, serverError } from '@/lib/api-reply'

/**
 * Public (authenticated) endpoint for listing active applications.
 * Used by dynamic form dropdowns (e.g., "Application Access" catalog item).
 */
export async function GET(request: NextRequest) {
  // Any signed-in person: the catalog's request forms list these for end
  // users to request by application. Names and access levels only.
  const guard = await requireUser(request)
  if (guard instanceof NextResponse) return guard
  try {
    const q = readListQuery(request)
    if (q instanceof NextResponse) return q
    const orgId = guard.orgId

    // Applications belong to services (migration 111); cost lives on the
    // service's licenses and is not part of this list.
    const result = await pool.query(`
      SELECT a.id, a.name, a.description, a.icon_url, a.access_levels, a.requires_approval,
             a.service_id, s.name AS service_name
      FROM applications a
      JOIN services s ON s.id = a.service_id
      WHERE a.organization_id = $1 AND a.is_active = true AND s.is_active = true
      ORDER BY a.name ASC
    `, [orgId])

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Error fetching applications:', error)
    return serverError('Failed to fetch applications')
  }
}
