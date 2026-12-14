import { NextRequest, NextResponse } from 'next/server'
import { query, queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { setTelemetryTier, buildInstallPing } from '@/lib/telemetry'
import { getEffectiveTelemetryState } from '@/lib/telemetry-consent'
import { logAudit, getClientIp } from '@/lib/audit'
import { fail, ok, readJson } from '@/lib/api-reply'

/**
 * GET /api/v1/settings/telemetry/details
 *
 * What Aegis shows beside core's telemetry setting (GET/PATCH
 * /api/v1/settings/telemetry): the instance id, the detail tier, the
 * effective consent (TELEMETRY_ENABLED=false wins), the consent log, the
 * next payload and the send log. Administrators.
 */
export async function GET(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId, orgId } = ctx

  // Authorization (audit 2026-07-23): telemetry settings expose the license
  // key + instance id — admin-only, matching the PATCH below.
  if (!(await isAdmin(userId))) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  // Get telemetry settings
  const org = await queryOne<{ instance_id: string; license_key: string | null; telemetry_tier: number }>(
    'SELECT instance_id, license_key, telemetry_tier FROM aegis_organization_details WHERE organization_id = $1',
    [orgId]
  )

  // Get recent telemetry log entries
  const logResult = await query<{
    id: string
    tier: number
    event_type: string
    payload: unknown
    status: string
    response_code: number | null
    error_message: string | null
    sent_at: string | null
    created_at: string
  }>(
    `SELECT id, tier, event_type, payload, status, response_code, error_message, sent_at, created_at
     FROM telemetry_log
     WHERE organization_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [orgId]
  )

  logAudit({
    orgId, userId, action: 'telemetry_settings.view', actionCategory: 'view',
    entityType: 'settings', entityName: 'telemetry',
    actorIp: getClientIp(request.headers),
  })

  // Effective consent state — env > db > default. Surface to the UI so
  // the operator can see WHY telemetry is on/off (env override is opaque
  // unless we tell them). PRINCIPLES.md #2 (consent-first telemetry).
  const consent = await getEffectiveTelemetryState(orgId)

  // Consent log (append-only per Principle 6) — the audit trail of every
  // state change since the install was created.
  const consentLog = await query<{
    id: string
    user_id: string | null
    action: string
    source: string
    prev_state: string
    new_state: string
    reason: string | null
    created_at: string
  }>(
    `SELECT id, user_id, action, source, prev_state, new_state, reason, created_at
       FROM telemetry_consent_log
      WHERE organization_id = $1
      ORDER BY created_at DESC
      LIMIT 50`,
    [orgId],
  )

  // Literal next-send payload preview, license key redacted to first 8
  // chars. Matches the wire format the heartbeat sender would post if it
  // fired right now. Operator audits the install — sees the same thing
  // the control plane would see.
  // license_key is null on community installs — the preview still renders
  // (license_key: null on the wire), matching what would actually be sent.
  const previewPayload = org?.instance_id
    ? buildInstallPing(
        org.instance_id,
        org.license_key
          ? (org.license_key.length > 8
              ? `${org.license_key.slice(0, 8)}...`
              : org.license_key)
          : null,
      )
    : null

  return ok({
    instance_id: org?.instance_id || null,
    license_key: org?.license_key || null,
    telemetry_tier: org?.telemetry_tier ?? 0,
    consent: {
      effective: consent.effective,
      source: consent.source,
      db_value: consent.dbValue,
    },
    consent_log: consentLog,
    preview_payload: previewPayload,
    log: logResult,
  })
}

/**
 * PATCH /api/v1/settings/telemetry/details
 * `{ telemetry_tier: 0 | 1 | 2 }`: how much detail is sent while telemetry
 * is on. Turning telemetry on or off is core's settings.telemetry.update.
 */
export async function PATCH(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId, orgId } = ctx

  // Authorization (audit M1): changing org telemetry settings is admin-only.
  if (!(await isAdmin(userId))) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  const body = await readJson<{ telemetry_tier?: unknown }>(request)
  if (body instanceof NextResponse) return body
  const tier = body?.telemetry_tier
  if (typeof tier !== 'number' || !Number.isInteger(tier) || tier < 0 || tier > 2) {
    return fail(400, 'invalid_request', 'Invalid tier. Must be 0, 1, or 2.')
  }
  await setTelemetryTier(orgId, tier)
  logAudit({
    orgId, userId, action: 'telemetry_settings.update', actionCategory: 'settings',
    entityType: 'settings', entityName: 'telemetry_tier',
    newValues: { telemetry_tier: tier },
    actorIp: getClientIp(request.headers),
  })

  return ok({ telemetry_tier: tier })
}
