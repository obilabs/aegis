import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { badRequest, fail, forbidden, notFound, ok, readJson, serverError, unavailable } from '@/lib/api-reply'
import { getClientIp, logAuditOnClient } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { mintToken, publicBaseUrl, publicUrlProblem } from '@/lib/setup-tokens'
import { pinnedProviderKey } from '@/lib/sign-in'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/accounts/{id}/password-reset: an administrator's password
 * reset. Mints a one-time set-password link and replies with it
 * (`set_password_url`, `expires_at`); administrators never set or learn a
 * password. The current password keeps working until the link is used,
 * unless `revoke_current` is true. Needs passwords:write (core's name for
 * it), an account the caller may act on (core_may_act_on_account: only an
 * owner resets an owner, only an owner or admin an admin; nobody their own
 * account here), and the organization setting admin_password_reset_enabled
 * (default on). Audited (`account.password_reset`) in the same transaction
 * as the link.
 */
const body = z.strictObject({ revoke_current: z.boolean().optional() })

export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'passwords:write')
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
    `SELECT email, core_may_act_on_account($3, id) AS may FROM accounts
      WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`, [id, ctx.orgId, ctx.userId])
  if (target.rows.length === 0) return notFound('Account not found')
  if (id === ctx.userId || !target.rows[0].may) return forbidden('You may not reset this person’s password')
  // An account that signs in with Google (or another outside provider) has
  // no password here to reset.
  if ((await pinnedProviderKey(pool, id)) !== 'credential') {
    return fail(409, 'conflict', 'This account signs in with an outside provider and has no password to reset.')
  }

  const baseUrl = publicBaseUrl()
  if (!baseUrl) return unavailable(publicUrlProblem())
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Compromised-credential path: clear the current password now so only
    // the link restores access.
    if (revokeCurrent) {
      await client.query(
        `UPDATE auth_accounts SET password = NULL, updated_at = now() WHERE provider_id = 'credential' AND account_id = $1`, [id])
    }
    const link = await mintToken({
      userId: id, orgId: ctx.orgId, purpose: 'reset', createdBy: ctx.userId, baseUrl, db: client,
    })
    await logAuditOnClient(client, {
      orgId: ctx.orgId, userId: ctx.userId, action: 'account.password_reset', actionCategory: 'update',
      entityType: 'user', entityId: id, entityName: target.rows[0].email,
      newValues: { revoke_current: revokeCurrent },
      actorIp: getClientIp(request.headers),
    })
    await client.query('COMMIT')
    return ok({ set_password_url: link.url, expires_at: link.expiresAt })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    return serverError('Failed to make the reset link', error)
  } finally {
    client.release()
  }
}
