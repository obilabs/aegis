import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { getOrgId, getUserId } from '@/lib/org'

/**
 * GET /api/portal/dashboard/my-software
 *
 * The licenses the signed-in person holds a seat of: their license_holder
 * links (migration 111), with the service and license name. No cost here yet.
 */
export async function GET(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const orgId = await getOrgId()
  // App users.id (UUID) resolved from the session email; session.user.id is the
  // Better Auth id (not a UUID) and made every My Hub widget fail.
  const userId = await getUserId(session.user.email).catch(() => null)
  if (!userId) {
    return NextResponse.json({ error: 'No application user for this session' }, { status: 403 })
  }

  try {
    // 'contact' < 'license', so the person is the a end of a seat link.
    const result = await pool.query(`
      SELECT s.name AS service_name, l.name AS license_name, il.created_at AS granted_at
        FROM users u
        JOIN item_links il ON il.organization_id = u.organization_id AND il.a_type = 'contact'
                          AND il.a_id = u.contact_id AND il.b_type = 'license' AND il.role = 'license_holder'
        JOIN service_licenses l ON l.id = il.b_id AND l.is_active
        JOIN services s ON s.id = l.service_id AND s.is_active
       WHERE u.id = $1 AND u.organization_id = $2
       ORDER BY lower(s.name), lower(l.name)
       LIMIT 50
    `, [userId, orgId])

    return NextResponse.json({
      software: result.rows,
      total: result.rows.length,
    })
  } catch (error) {
    console.error('My software fetch error:', error)
    return NextResponse.json({ error: 'Failed to fetch software' }, { status: 500 })
  }
}
