/**
 * GET /api/v1/api-keys/[id]/cascade-preview
 *
 * Returns the read-only counts the confirmation modal shows before
 * the admin commits: how many child keys, msp_provisioned accounts,
 * live sessions, and (safe-to-keep) customer_linked_to_msp accounts
 * are on this pairing.
 *
 * Admin-only. Zero side effects.
 */

import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { auth } from '@/lib/auth'
import { getOrgId } from '@/lib/org'
import { queryOne } from '@/lib/db'
import { previewCascade } from '@/lib/cascade-revoke'
import { fail, ok } from '@/lib/api-reply'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session?.user) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }
  if (!(await isAdminRequest(request))) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  const { id: pairingKeyId } = await params
  const orgId = await getOrgId()

  const target = await queryOne<{ key_type: string; name: string }>(
    `SELECT key_type, name FROM api_keys
      WHERE id = $1 AND organization_id = $2`,
    [pairingKeyId, orgId],
  )
  if (!target) {
    return fail(404, 'not_found', 'API key not found')
  }
  if (target.key_type !== 'mtp_pairing') {
    return fail(400, 'invalid_request', 'Cascade preview only applies to Aegis MTP pairing keys')
  }

  const preview = await previewCascade({ pairingKeyId, orgId })
  return ok({ ...preview, pairing_name: target.name })
}
