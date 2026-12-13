import { auth } from '@/lib/auth'
import { queryOne } from '@/lib/db'
import { getUserPermissions } from '@/lib/permissions'
import { NextResponse } from 'next/server'

/**
 * GET /api/portal/permissions
 *
 * Returns the current user's RBAC permissions. Used by the portal layout
 * to determine sidebar navigation visibility.
 */
export async function GET(request: Request) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const itsmUser = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE lower(email) = lower($1) AND status <> 'deleted' LIMIT 1`,
      [session.user.email]
    )

    if (!itsmUser) {
      // No account for this session: treat as an end user
      return NextResponse.json({
        permissions: [],
        ticketAccess: 'own',
        adminAccess: false,
      })
    }

    const perms = await getUserPermissions(itsmUser.id)

    return NextResponse.json({
      permissions: perms.permissions,
      ticketAccess: perms.ticketAccess,
      adminAccess: perms.adminAccess,
    })
  } catch (error) {
    console.error('Error fetching permissions:', error)
    return NextResponse.json({ error: 'Failed to fetch permissions' }, { status: 500 })
  }
}
