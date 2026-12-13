/**
 * requireAdmin — route guard for admin-only internal (session-auth) routes.
 *
 * Centralizes the session → account → `isAdmin` resolution so every
 * admin-only mutation gates the same way (audit C1/C2/M1/M2). Returns the
 * resolved `{ userId, orgId }` on success, or a NextResponse (401/403/404)
 * to return directly.
 *
 * For routes that already resolved the user via `getAuthContext` (which
 * yields `userId`), gate inline with `isAdmin(userId)` instead — no need to
 * re-resolve.
 *
 * Usage:
 *   const admin = await requireAdmin(request)
 *   if (admin instanceof NextResponse) return admin
 *   // admin.userId / admin.orgId are available
 */

import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { getOrgId } from '@/lib/org'
import { queryOne } from '@/lib/db'
import { isAdmin } from '@/lib/permissions'
import { guardRefusal } from '@/lib/api-reply'
import { isDatabaseUnavailable } from '@/lib/db-availability'

export interface AdminContext {
  userId: string
  orgId: string
}

export async function requireAdmin(
  request: NextRequest,
): Promise<AdminContext | NextResponse> {
  try {
    return await checkAdmin(request)
  } catch (err) {
    // No database connection: a 503 the caller retries, not a refusal.
    if (isDatabaseUnavailable(err)) return guardRefusal(request, 503, 'unavailable', 'The service is busy. Try again shortly.')
    throw err
  }
}

async function checkAdmin(request: NextRequest): Promise<AdminContext | NextResponse> {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return guardRefusal(request, 401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const user = await queryOne<{ id: string }>(
    "SELECT id FROM accounts WHERE id = $1 AND organization_id = $2 AND status = 'active'",
    [session.user.id, orgId],
  )
  if (!user) {
    return guardRefusal(request, 404, 'not_found', 'User not found')
  }
  if (!(await isAdmin(user.id))) {
    return guardRefusal(request, 403, 'forbidden', 'Admin access required')
  }
  return { userId: user.id, orgId }
}
