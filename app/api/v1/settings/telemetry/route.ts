import { NextRequest, NextResponse } from 'next/server'
import { queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { setTelemetryEnabled } from '@/lib/telemetry-consent'
import { logAudit, getClientIp } from '@/lib/audit'
import { fail, ok, readCoreBody } from '@/lib/api-reply'

/**
 * Telemetry consent: core's settings.telemetry.get and
 * settings.telemetry.update, the stored setting `{ enabled, updated_at,
 * updated_by }`. TELEMETRY_ENABLED=false on the server still wins; the
 * effective state, the tier and the logs are at
 * /api/v1/settings/telemetry/details. Administrators.
 *
 * Every change goes through setTelemetryEnabled(), which appends to the
 * consent log in the same transaction. Before the setup wizard has stored
 * a choice there is no row, and GET answers 404.
 */

async function readSetting(orgId: string) {
  return queryOne<{ enabled: boolean; updated_at: Date; updated_by: string | null }>(
    'SELECT enabled, updated_at, updated_by FROM telemetry_settings WHERE organization_id = $1',
    [orgId],
  )
}

async function requireTelemetryAdmin(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return fail(401, 'unauthorized', 'Unauthorized')
  // Authorization (audit M1): telemetry settings are admin-only.
  if (!(await isAdmin(ctx.userId))) return fail(403, 'forbidden', 'Admin access required')
  return ctx
}

export async function GET(request: NextRequest) {
  const ctx = await requireTelemetryAdmin(request)
  if (ctx instanceof NextResponse) return ctx
  const row = await readSetting(ctx.orgId)
  if (!row) return fail(404, 'not_found', 'No telemetry choice has been stored yet')
  return ok(row)
}

export async function PATCH(request: NextRequest) {
  const ctx = await requireTelemetryAdmin(request)
  if (ctx instanceof NextResponse) return ctx
  const { userId, orgId } = ctx

  const body = await readCoreBody(request, 'settings.telemetry.update')
  if (body instanceof NextResponse) return body

  await setTelemetryEnabled(
    orgId,
    body.enabled,
    userId,
    'settings_ui',
    body.enabled ? 'Enabled via portal settings tile.' : 'Disabled via portal settings tile.',
  )
  logAudit({
    orgId, userId, action: 'telemetry_consent.change', actionCategory: 'settings',
    entityType: 'settings', entityName: 'telemetry_enabled',
    newValues: { telemetry_enabled: body.enabled },
    actorIp: getClientIp(request.headers),
  })

  return ok(await readSetting(orgId))
}
