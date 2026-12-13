import { NextRequest, NextResponse } from 'next/server'
import { forbidden, pageOf, readListQuery, serverError, unauthorized } from '@/lib/api-reply'
import { auth } from '@/lib/auth'
import { query, queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'

export async function GET(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return unauthorized()
  }

  const orgId = await getOrgId()

  // Authorization (audit C1): the vault (including its category structure) is
  // admin-only. Resolve the ITSM user for the session and gate on admin.
  const itsmUser = await queryOne<{ id: string }>(
    "SELECT id FROM accounts WHERE lower(email) = lower($1) AND organization_id = $2 AND status <> 'deleted' LIMIT 1",
    [session.user.email, orgId]
  )
  if (!itsmUser || !(await hasPermission(itsmUser.id, 'credentials:read'))) {
    return forbidden('Credential vault access required')
  }

  const q = readListQuery(request)
  if (q instanceof NextResponse) return q

  try {
    const categories = await query(
      `SELECT id, name, description, icon, color, display_order
       FROM credential_categories
       WHERE organization_id = $1
       ORDER BY display_order, name`,
      [orgId]
    )

    return pageOf(categories, q)
  } catch (error) {
    console.error('Failed to fetch credential categories:', error)
    return serverError('Failed to fetch categories')
  }
}
