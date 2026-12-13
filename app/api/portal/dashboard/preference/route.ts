import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { accountRoleShapeSql } from '@/lib/roles'

/**
 * GET /api/portal/dashboard/preference
 * Returns user's dashboard view preference and permission level.
 */
export async function GET(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const orgId = await getOrgId()
  const userId = (session.user as { id: string }).id

  try {
    const result = await pool.query(`
      SELECT
        pr.dashboard_view_preference,
        ac.name,
        ${accountRoleShapeSql('ac.id')} AS permissions
      FROM accounts ac
      LEFT JOIN aegis_account_preferences pr ON pr.account_id = ac.id
      WHERE ac.organization_id = $1 AND ac.id = $2
      LIMIT 1
    `, [orgId, userId])

    const user = result.rows[0]
    if (!user) {
      return NextResponse.json({
        view: 'my-hub',
        ticket_access: 'own',
        user_name: session.user.name || 'User',
      })
    }

    const permissions = user.permissions || {}
    const ticketAccess = ['own', 'team', 'all'].includes(permissions.ticket_access)
      ? permissions.ticket_access
      : 'own'

    return NextResponse.json({
      view: user.dashboard_view_preference || (ticketAccess === 'own' ? 'my-hub' : 'ops'),
      ticket_access: ticketAccess,
      can_switch: ticketAccess !== 'own',
      user_name: user.name || session.user.name || 'User',
    })
  } catch (error) {
    console.error('Dashboard preference fetch error:', error)
    return NextResponse.json({ error: 'Failed to fetch preference' }, { status: 500 })
  }
}

/**
 * POST /api/portal/dashboard/preference
 * Update user's dashboard view preference.
 */
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const orgId = await getOrgId()
  const userId = (session.user as { id: string }).id

  try {
    const body = await request.json()
    const { view } = body

    if (!['my-hub', 'ops'].includes(view)) {
      return NextResponse.json({ error: 'Invalid view' }, { status: 400 })
    }

    await pool.query(
      `INSERT INTO aegis_account_preferences (account_id, dashboard_view_preference)
       SELECT ac.id, $1 FROM accounts ac WHERE ac.organization_id = $2 AND ac.id = $3
       ON CONFLICT (account_id) DO UPDATE
          SET dashboard_view_preference = EXCLUDED.dashboard_view_preference, updated_at = NOW()`,
      [view, orgId, userId]
    )

    return NextResponse.json({ success: true, view })
  } catch (error) {
    console.error('Dashboard preference update error:', error)
    return NextResponse.json({ error: 'Failed to update preference' }, { status: 500 })
  }
}
