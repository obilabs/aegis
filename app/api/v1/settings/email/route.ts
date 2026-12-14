/**
 * Email settings: core's settings.email.get and settings.email.update.
 *
 * GET   /api/v1/settings/email  the settings in core's emailSettings shape
 * PATCH /api/v1/settings/email  core's emailSettingsUpdate; a new provider or
 *                               a first save needs its config
 *
 * Administrators only. The provider config is stored encrypted and never
 * returned: `has_config` says whether one is stored. Before the first save
 * there is no row, and GET answers 404.
 */

import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { getProvider, PROVIDER_IDS, type ProviderId } from '@obilabs/email'
import { pool, queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { getEmailSettings, saveEmailSettings } from '@/lib/email-settings'
import { badRequest, fail, ok, readCoreBody, serverError } from '@/lib/api-reply'

/** The email_settings row in core's emailSettings shape. */
const EMAIL_SETTINGS_SQL = `
  SELECT provider, config_envelope IS NOT NULL AS has_config, from_address, from_name, reply_to,
         last_test_at, last_test_outcome, last_test_error,
         last_send_at, last_send_outcome, last_send_error,
         queue_paused_at, queue_paused_by, queue_rate_per_minute, updated_at, updated_by
    FROM email_settings
   WHERE organization_id = $1`

async function readSettings(orgId: string) {
  return queryOne<Record<string, unknown>>(EMAIL_SETTINGS_SQL, [orgId])
}

async function requireEmailAdmin(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return fail(401, 'unauthorized', 'Unauthorized')
  if (!(await isAdminRequest(request))) return fail(403, 'forbidden', 'Admin access required')
  return ctx
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireEmailAdmin(request)
    if (ctx instanceof NextResponse) return ctx
    const row = await readSettings(ctx.orgId)
    if (!row) return fail(404, 'not_found', 'Email is not set up yet')
    return ok(row)
  } catch (error) {
    console.error('Failed to load email settings:', error)
    return serverError('Failed to load email settings', error)
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await requireEmailAdmin(request)
    if (ctx instanceof NextResponse) return ctx
    const { orgId, userId } = ctx

    const body = await readCoreBody(request, 'settings.email.update')
    if (body instanceof NextResponse) return body

    const current = await readSettings(orgId)
    const provider = (body.provider ?? current?.provider) as string | undefined
    if (!provider || !(PROVIDER_IDS as readonly string[]).includes(provider)) {
      return badRequest('Choose an email provider.', [{ path: 'provider', message: 'Unknown or missing provider' }])
    }
    const changesProvider = current != null && provider !== current.provider
    let config: unknown = body.config
    if (config === undefined) {
      if (!current || changesProvider) {
        return badRequest('Enter the provider settings.', [{ path: 'config', message: 'Required for a new provider' }])
      }
      config = (await getEmailSettings(orgId))?.config
      if (config === undefined) {
        return badRequest('Enter the provider settings again.', [{ path: 'config', message: 'No stored config could be read' }])
      }
    }
    const checked = getProvider(provider as ProviderId).configSchema.safeParse(config)
    if (!checked.success) {
      return badRequest(`Invalid config for provider ${provider}`, checked.error.issues.map(i => ({ path: `config.${i.path.join('.')}`, message: i.message })))
    }
    const fromAddress = body.from_address ?? (current?.from_address as string | undefined)
    if (!fromAddress) {
      return badRequest('Enter the address email is sent from.', [{ path: 'from_address', message: 'Required' }])
    }

    await saveEmailSettings({
      orgId,
      provider: provider as ProviderId,
      config: checked.data,
      fromAddress,
      fromName: body.from_name !== undefined ? body.from_name : (current?.from_name as string | null | undefined) ?? null,
      replyTo: body.reply_to !== undefined ? body.reply_to : (current?.reply_to as string | null | undefined) ?? null,
    })
    await pool.query(
      `UPDATE email_settings SET updated_by = $2, queue_rate_per_minute = COALESCE($3, queue_rate_per_minute)
        WHERE organization_id = $1`,
      [orgId, userId, body.queue_rate_per_minute ?? null],
    )

    return ok(await readSettings(orgId))
  } catch (error) {
    console.error('Failed to save email settings:', error)
    return serverError('Failed to save email settings', error)
  }
}
