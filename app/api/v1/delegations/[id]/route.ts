import { auth } from '@/lib/auth'
import { queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { badRequest, forbidden, notFound, ok, serverError, unauthorized } from '@/lib/api-reply'
import { NextRequest } from 'next/server'

/**
 * DELETE /api/v1/delegations/[id]
 *
 * Cancel a delegation early. Only the delegator or an admin can cancel.
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return unauthorized()
    }

    const { id } = await params
    const orgId = await getOrgId()

    const itsmUser = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE email = $1 LIMIT 1`,
      [session.user.email]
    )
    if (!itsmUser) {
      return notFound('User not found')
    }

    // Get delegation
    const delegation = await queryOne<{ delegator_id: string; is_active: boolean }>(
      `SELECT delegator_id, is_active FROM user_delegations
       WHERE id = $1 AND organization_id = $2`,
      [id, orgId]
    )

    if (!delegation) {
      return notFound('Delegation not found')
    }

    if (!delegation.is_active) {
      return badRequest('Delegation already cancelled')
    }

    // Only delegator or admin can cancel
    const userIsAdmin = await isAdmin(itsmUser.id)
    if (delegation.delegator_id !== itsmUser.id && !userIsAdmin) {
      return forbidden('Only the delegator or an admin can cancel')
    }

    await queryOne(
      `UPDATE user_delegations
       SET is_active = false, cancelled_at = NOW(), cancelled_by = $1
       WHERE id = $2
       RETURNING id`,
      [itsmUser.id, id]
    )

    return ok({ id, is_active: false })
  } catch (error) {
    console.error('Error cancelling delegation:', error)
    return serverError('Failed to cancel delegation')
  }
}
