/**
 * Self-service personal API keys.
 *
 * GET  /api/v1/me/api-keys — list THIS user's personal keys.
 * POST /api/v1/me/api-keys — issue a personal key for THIS user.
 *
 * Spec: openspec/changes/api-keys-typed-scoped (D4 self-service +
 * scope ceiling + quota).
 *
 * Session auth, NO admin check — any authenticated user can manage
 * their own personal keys. The two security boundaries here:
 *
 *   1. **Quota** — `PERSONAL_KEY_QUOTA` (5) non-revoked personal keys
 *      per user. Revoked keys don't count.
 *   2. **Scope ceiling** — `userMaxScopes(userId)` is derived from the
 *      user's role permissions. A user can never grant scopes that
 *      exceed their own in-app permissions; requested scopes outside
 *      the ceiling are silently dropped from the granted set and
 *      surfaced in the response as `dropped` so the UI can warn.
 *
 * The admin-issued types (service, vendor, mtp_pairing) go through
 * `/api/v1/api-keys` instead — different surface, different
 * audit contract.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { AegisPermissionSchema } from '@/lib/roles'
import { pool, queryOne } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { generateApiKey } from '@/lib/api-keys'
import {
  PERSONAL_KEY_QUOTA,
  adminFullKeyRefusal,
  apiKeyWriteRefusal,
  intersectScopes,
  personalKeysForUser,
  userMaxScopes,
} from '@/lib/api-key-scopes'
import { created, fail, ok, refuse, serverError } from '@/lib/api-reply'

// `getAuthContext` throws when no org row exists. Same 412 convention
// as `/api/v1/api-keys`.
function isNoOrgError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('No organization found')
}
function noOrgResponse() {
  return fail(412, 'setup_not_completed', 'Run the setup wizard before creating API keys.', { setupUrl: '/portal/setup/wizard' })
}

// ---------------------------------------------------------------------------
// GET — this user's personal keys (never returns hash or full key)
// ---------------------------------------------------------------------------

export async function GET(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }
    const { userId } = ctx
    const { count, keys } = await personalKeysForUser(userId)
    const ceiling = await userMaxScopes(userId)
    return ok({
      apiKeys: keys,
      quota: { used: count, max: PERSONAL_KEY_QUOTA },
      maxScopes: ceiling,
    })
  } catch (error) {
    if (isNoOrgError(error)) return noOrgResponse()
    console.error('Failed to list personal API keys:', error)
    return serverError('Failed to list API keys', error)
  }
}

// ---------------------------------------------------------------------------
// POST — create a personal key for THIS user
// ---------------------------------------------------------------------------

const CreatePersonalKeySchema = z.object({
  name: z.string().min(1).max(100),
  scopes: z.array(AegisPermissionSchema).min(1, 'At least one scope is required'),
  // 1-365 days. The DB default is 90 — keep parity here so the UI can
  // omit the field and get the same default the admin form does.
  expires_in_days: z.number().int().min(1).max(365).default(90),
})

export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }
    const { userId, orgId } = ctx

    const body = await request.json()
    const parsed = CreatePersonalKeySchema.safeParse(body)
    if (!parsed.success) {
      return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
    }
    const { name, scopes: requested, expires_in_days } = parsed.data

    // Quota first — cheap check, fails fast before key generation.
    const { count } = await personalKeysForUser(userId)
    if (count >= PERSONAL_KEY_QUOTA) {
      return fail(409, 'quota_exceeded', `You already have ${PERSONAL_KEY_QUOTA} active personal keys. Revoke one before creating another.`, { quota: { used: count, max: PERSONAL_KEY_QUOTA } })
    }

    // Ceiling check. Drop scopes the user can't grant; tell the UI
    // which ones we dropped so it can show a "we removed these" hint.
    const ceiling = await userMaxScopes(userId)
    const { granted, dropped } = intersectScopes(requested, ceiling)
    if (granted.length === 0) {
      return fail(403, 'no_grantable_scopes', 'None of the requested scopes are within your role permissions. Ask an admin to widen your role or pick from your allowed scopes.', { requested, maxScopes: ceiling })
    }

    // A role holding admin:full that is not core's built-in owner or admin
    // cannot hold an admin:full key (core refuses it).
    const adminFull = await adminFullKeyRefusal(pool, userId, granted)
    if (adminFull) return fail(403, 'admin_full_refused', adminFull)

    const { fullKey, prefix, hash } = generateApiKey()
    const expiresAt = new Date(Date.now() + expires_in_days * 24 * 60 * 60 * 1000)

    // One statement writes the key and its Aegis details row, so both
    // land or neither does. The reply keeps `permissions` (= scopes).
    const row = await queryOne(
      `WITH k AS (
         INSERT INTO api_keys
           (organization_id, name, key_hash, key_prefix, scopes,
            rate_limit_per_minute, expires_at, key_type, account_id, created_by)
         VALUES ($1, $2, $3, $4, $5::text[],
                 $6, $7, 'personal', $8, $8)
         RETURNING id, name, key_prefix, scopes, rate_limit_per_minute,
                   expires_at, key_type, account_id, created_at
       ), d AS (
         INSERT INTO aegis_api_key_details (api_key_id, ai_context_level)
         SELECT id, $9 FROM k
         RETURNING ai_context_level
       )
       SELECT k.id, k.name, k.key_prefix, k.scopes, to_jsonb(k.scopes) AS permissions,
              k.rate_limit_per_minute AS rate_limit, k.expires_at, d.ai_context_level,
              k.key_type, k.account_id AS key_owner_user_id, k.created_at
         FROM k, d`,
      [
        orgId,
        name,
        hash,
        prefix,
        granted,
        500,
        expiresAt.toISOString(),
        userId,
        'end_user',
      ],
    )

    return created({
        ...row,
        api_key: fullKey,
        granted,
        dropped,
        message:
          dropped.length > 0
            ? `Store this key securely — it will not be shown again. ${dropped.length} requested scope(s) were not granted because they exceed your role permissions.`
            : 'Store this key securely. It will not be shown again.',
      })
  } catch (error) {
    if (isNoOrgError(error)) return noOrgResponse()
    const refused = apiKeyWriteRefusal(error)
    if (refused) return refuse(refused.status, refused.message)
    console.error('Failed to create personal API key:', error)
    return serverError('Failed to create API key', error)
  }
}
