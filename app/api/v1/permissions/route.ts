import { auth } from '@/lib/auth'
import { queryOne } from '@/lib/db'
import { getUserPermissions } from '@/lib/permissions'
import { ok, serverError, unauthorized } from '@/lib/api-reply'

/**
 * GET /api/v1/permissions
 *
 * Returns the current user's RBAC permissions. Used by the portal layout
 * to determine sidebar navigation visibility.
 */
export async function GET(request: Request) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) return unauthorized()

    const itsmUser = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE lower(email) = lower($1) AND status <> 'deleted' LIMIT 1`,
      [session.user.email]
    )

    if (!itsmUser) {
      // No account for this session: treat as an end user
      return ok({ permissions: [], ticketAccess: 'own', adminAccess: false })
    }

    const perms = await getUserPermissions(itsmUser.id)

    return ok({
      permissions: perms.permissions,
      ticketAccess: perms.ticketAccess,
      adminAccess: perms.adminAccess,
    })
  } catch (error) {
    console.error('Error fetching permissions:', error)
    return serverError('Failed to fetch permissions')
  }
}
