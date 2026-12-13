/**
 * Self-service revoke for personal API keys.
 *
 * DELETE /api/v1/me/api-keys/[id] — revoke (revoked_at set) a
 * personal key owned by THIS user.
 *
 * Ownership is enforced by the WHERE clause: key_type='personal' AND
 * account_id = currentUser. A user trying to revoke someone
 * else's key (or an org-owned admin-issued key) gets 404 — we don't
 * disclose the existence of keys outside their scope.
 */

import { NextRequest, NextResponse } from 'next/server'
import { queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { fail, ok, serverError } from '@/lib/api-reply'

function isNoOrgError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('No organization found')
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }
    const { userId, orgId } = ctx
    const { id } = await params

    const row = await queryOne(
      `UPDATE api_keys
          SET revoked_at = COALESCE(revoked_at, NOW()),
              revoked_by = CASE WHEN revoked_at IS NULL THEN $3::uuid ELSE revoked_by END,
              revoked_reason = CASE WHEN revoked_at IS NULL THEN 'revoked by its owner'
                                    ELSE revoked_reason END
        WHERE id = $1
          AND organization_id = $2
          AND key_type = 'personal'
          AND account_id = $3
        RETURNING id, name, (revoked_at IS NULL) AS is_active`,
      [id, orgId, userId],
    )

    if (!row) {
      return fail(404, 'not_found', 'API key not found')
    }

    return ok({ message: 'API key revoked', ...row })
  } catch (error) {
    if (isNoOrgError(error)) {
      return fail(412, 'precondition_failed', 'Setup not completed')
    }
    console.error('Failed to revoke personal API key:', error)
    return serverError('Failed to revoke API key', error)
  }
}
