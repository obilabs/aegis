import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { badRequest, fail, notFound, ok, readJson } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { mintToken, publicBaseUrl } from '@/lib/setup-tokens'
import { pinnedProviderKey } from '@/lib/sign-in'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/accounts/{id}/password-reset: an administrator's password
 * reset. Mints a one-time set-password link and replies with it
 * (`set_password_url`, `expires_at`); administrators never set or learn a
 * password. The current password keeps working until the link is used,
 * unless `revoke_current` is true. Needs accounts:write, and the
 * organization setting admin_password_reset_enabled (default on).
 */
const body = z.strictObject({ revoke_current: z.boolean().optional() })

export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')

  const setting = await pool.query<{ enabled: boolean }>(
    `SELECT COALESCE((settings->>'admin_password_reset_enabled')::boolean, true) AS enabled
       FROM aegis_organization_details WHERE organization_id = $1`,
    [ctx.orgId],
  )
  if (setting.rows[0] && setting.rows[0].enabled === false) {
    return fail(403, 'admin_reset_disabled', 'Password resets by an administrator are turned off for this organization.')
  }

  const text = await request.clone().text()
  let revokeCurrent = false
  if (text.trim()) {
    const raw = await readJson(request)
    if (raw instanceof NextResponse) return raw
    const parsed = body.safeParse(raw)
    if (!parsed.success) return badRequest('The request body does not match this endpoint.')
    revokeCurrent = parsed.data.revoke_current === true
  }

  const target = await pool.query(
    `SELECT email FROM accounts WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`, [id, ctx.orgId])
  if (target.rows.length === 0) return notFound('Account not found')
  // An account that signs in with Google (or another outside provider) has
  // no password here to reset.
  if ((await pinnedProviderKey(pool, id)) !== 'credential') {
    return fail(409, 'conflict', 'This account signs in with an outside provider and has no password to reset.')
  }

  // Compromised-credential path: clear the current password now so only the
  // link restores access.
  if (revokeCurrent) {
    await pool.query(
      `UPDATE auth_accounts SET password = NULL, updated_at = now() WHERE provider_id = 'credential' AND account_id = $1`, [id])
  }
  const link = await mintToken({ userId: id, orgId: ctx.orgId, purpose: 'reset', createdBy: ctx.userId, baseUrl: publicBaseUrl(request) })
  return ok({ set_password_url: link.url, expires_at: link.expiresAt })
}
