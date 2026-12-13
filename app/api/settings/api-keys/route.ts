/**
 * Admin API Keys — list (all) & create (any type).
 *
 * GET  /api/settings/api-keys — list every key in the org with owner
 *                               info, type, and migration status.
 * POST /api/settings/api-keys — admin-issued org-owned key (service,
 *                               vendor or mtp_pairing).
 *
 * Spec: openspec/changes/api-keys-typed-scoped (D2 + D4 + D5).
 *
 * Type semantics:
 *   - personal           → bound to a user; scopes capped by THAT user's
 *                          ceiling (admin can't grant scopes the owner
 *                          doesn't have in-app); counts toward owner's
 *                          quota.
 *   - service            → org-owned; the organization's own automation.
 *                          No per-call headers.
 *   - vendor             → org-owned; held by an outside firm. Bearer
 *                          auths the firm, per-call headers carry the
 *                          actor assertion on every write/delete. Header
 *                          enforcement lives in `requireScope`, not
 *                          here.
 *   - mtp_pairing        → org-owned; an Aegis MTP pairing (15-minute
 *                          window + single-use handshake).
 *
 * Full key is returned exactly once on creation.
 */

import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import type { AegisPermission } from '@obilabs/core'
import { AegisPermissionSchema } from '@/lib/roles'
import { pool, query, queryOne } from '@/lib/db'
import { adminFullKeyRefusal, apiKeyWriteRefusal } from '@/lib/api-key-scopes'
import { getAuthContext } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { generateApiKey } from '@/lib/api-keys'
import { issuePairing } from '@/lib/mtp-pairings'

function isNoOrgError(err: unknown): boolean {
  return err instanceof Error && err.message.startsWith('No organization found')
}
function noOrgResponse() {
  return NextResponse.json(
    {
      error: 'setup-not-completed',
      message: 'Run the setup wizard before creating API keys.',
      setupUrl: '/portal/setup/wizard',
    },
    { status: 412 },
  )
}

// ---------------------------------------------------------------------------
// GET — list every key in the org (admin view)
// ---------------------------------------------------------------------------
//
// JOIN accounts to surface the owner email for personal keys (NULL for
// org-owned types). `scopes` is the one store of a key's grants; the
// reply also carries it as `permissions` so the field names stay put.

export async function GET(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { orgId } = ctx
    // DB-backed admin check (isAdmin) — NOT session.user.role, which is stale
    // under cookieCache after the setup wizard promotes the first user (session
    // was minted at signup with role='user'). This is why a freshly-set-up
    // admin got "Admin access required" on MTP Pairing until re-login.
    if (!(await isAdmin(ctx.userId))) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const keys = await query(
      `SELECT k.id, k.name, k.key_prefix, to_jsonb(k.scopes) AS permissions, k.scopes,
              k.rate_limit_per_minute AS rate_limit, k.expires_at, k.last_used_at,
              (k.revoked_at IS NULL) AS is_active,
              COALESCE(d.ai_context_level, 'end_user') AS ai_context_level,
              k.created_at, k.created_by,
              k.key_type, k.account_id AS key_owner_user_id, d.migrated_at,
              k.pairing_window_expires_at, k.paired_at,
              host(k.paired_from_ip) AS paired_from_ip, k.paired_user_agent,
              owner.email AS key_owner_email,
              NULLIF(owner.name, '') AS key_owner_name
         FROM api_keys k
         LEFT JOIN aegis_api_key_details d ON d.api_key_id = k.id
         LEFT JOIN accounts owner ON owner.id = k.account_id
        WHERE k.organization_id = $1
        ORDER BY k.created_at DESC`,
      [orgId],
    )

    // Per-org migration banner state — surfaces alongside the list so
    // the UI doesn't need a separate round-trip.
    const banner = await queryOne<{
      pending: number
      dismissed_at: string | null
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM api_keys k
            JOIN aegis_api_key_details d ON d.api_key_id = k.id
           WHERE k.organization_id = $1 AND d.migrated_at IS NOT NULL)
         AS pending,
         (SELECT migration_banner_dismissed_at FROM aegis_organization_details
            WHERE organization_id = $1)
         AS dismissed_at`,
      [orgId],
    )

    return NextResponse.json({
      apiKeys: keys,
      migration: {
        pendingVerification: banner?.pending ?? 0,
        dismissedAt: banner?.dismissed_at ?? null,
      },
    })
  } catch (error) {
    if (isNoOrgError(error)) return noOrgResponse()
    console.error('Failed to list API keys:', error)
    return NextResponse.json({ error: 'Failed to list API keys' }, { status: 500 })
  }
}

// ---------------------------------------------------------------------------
// POST — admin issues a key of any type
// ---------------------------------------------------------------------------

// Personal keys are self-service ONLY (POST /api/portal/me/api-keys).
// Admin-issued keys are always org-owned — never personal-on-behalf —
// so the owner remains the sole authority for their own automation
// creds. Schema enforces that even before the route logic.
const CreateKeySchema = z.discriminatedUnion('key_type', [
  // Service — org-owned, the organization's own automation. No actor
  // headers.
  z.object({
    key_type: z.literal('service'),
    name: z.string().min(1).max(100),
    scopes: z.array(AegisPermissionSchema).min(1),
    rate_limit: z.number().int().min(0).max(100000).default(500),
    expires_in_days: z.number().int().min(1).max(365).default(90),
    ai_context_level: z.enum(['end_user', 'technician', 'admin']).default('technician'),
  }),
  // Vendor — org-owned, held by an outside firm; per-call headers
  // required on writes/deletes at the requireScope chokepoint. Admin
  // records the partner label for forensic context (stored as the key's
  // provider name).
  z.object({
    key_type: z.literal('vendor'),
    name: z.string().min(1).max(100),
    scopes: z.array(AegisPermissionSchema).min(1),
    partner_label: z.string().min(1).max(120).optional(),
    rate_limit: z.number().int().min(0).max(100000).default(500),
    expires_in_days: z.number().int().min(1).max(365).default(90),
    ai_context_level: z.enum(['end_user', 'technician', 'admin']).default('technician'),
  }),
  // Aegis MTP pairing — org-owned. Bespoke 15-minute pairing window
  // + single-use binding contract per api-keys-mtp-unification.
  // Scopes are CUSTOMER-CHOSEN — the customer decides what the
  // bound MTP can read/write/delete. Default at creation is
  // ['tickets:read'] but the picker lets them grant more. The
  // pairing window + single-use binding (key security) and the
  // scope set (authorization) are orthogonal axes — security
  // mechanics here, scope authority via the standard scopes array.
  // Window is set to NOW() + 15 minutes inside issuePairing(); no
  // expires_in_days field (pairing keys don't have an expiry — they
  // expire by being revoked, not by clock).
  z.object({
    key_type: z.literal('mtp_pairing'),
    name: z.string().min(1).max(100),
    scopes: z.array(AegisPermissionSchema).min(1),
  }),
])

export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { userId, orgId } = ctx
    // DB-backed admin check (isAdmin) — NOT session.user.role, which is stale
    // under cookieCache after the setup wizard promotes the first user (session
    // was minted at signup with role='user'). This is why a freshly-set-up
    // admin got "Admin access required" on MTP Pairing until re-login.
    if (!(await isAdmin(ctx.userId))) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const body = await request.json()
    const parsed = CreateKeySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten() },
        { status: 400 },
      )
    }
    const data = parsed.data

    // Core lets only a built-in owner or admin create an admin:full key; a
    // custom role with admin:full gets a 403 here, not a database error.
    const adminFull = await adminFullKeyRefusal(pool, userId, data.scopes)
    if (adminFull) return NextResponse.json({ error: adminFull }, { status: 403 })

    // mtp_pairing routes through the bespoke issuePairing() helper
    // because the pairing contract (15-min window column, atomic-claim
    // friendly INSERT) is distinct from the generic admin INSERT path.
    if (data.key_type === 'mtp_pairing') {
      const pairing = await issuePairing({
        organizationId: orgId,
        displayName: data.name,
        createdByUserId: userId,
        scopes: data.scopes,
      })
      const row = await queryOne(
        `SELECT k.id, k.name, k.key_prefix, to_jsonb(k.scopes) AS permissions, k.scopes,
                k.rate_limit_per_minute AS rate_limit, k.expires_at,
                COALESCE(d.ai_context_level, 'end_user') AS ai_context_level,
                k.key_type, k.account_id AS key_owner_user_id,
                k.pairing_window_expires_at, k.paired_at,
                k.created_at
           FROM api_keys k
           LEFT JOIN aegis_api_key_details d ON d.api_key_id = k.id
          WHERE k.id = $1`,
        [pairing.id],
      )
      return NextResponse.json(
        {
          ...row,
          api_key: pairing.fullKey,
          granted: data.scopes,
          dropped: [],
          pairing_window_expires_at: pairing.pairingWindowExpiresAt,
          message:
            'Save this key NOW — it cannot be retrieved later. Hand it ' +
            'to your MTP to plug in. The MTP must complete the first ' +
            'handshake before the pairing window closes (15 minutes).',
        },
        { status: 201 },
      )
    }

    // Both other admin-issuable types are org-owned (no
    // account_id). Scope ceiling doesn't apply — admin is
    // acting as the org and can grant any canonical scope to an
    // integration.
    const grantedScopes: AegisPermission[] = data.scopes

    const { fullKey, prefix, hash } = generateApiKey()
    const expiresAt = new Date(
      Date.now() + data.expires_in_days * 24 * 60 * 60 * 1000,
    )

    // One statement writes the key and its Aegis details row, so both
    // land or neither does.
    const row = await queryOne(
      `WITH k AS (
         INSERT INTO api_keys
           (organization_id, name, key_hash, key_prefix, scopes,
            rate_limit_per_minute, expires_at, key_type, account_id, created_by)
         VALUES ($1, $2, $3, $4, $5::text[],
                 $6, $7, $8, NULL, $9)
         RETURNING id, name, key_prefix, scopes, rate_limit_per_minute,
                   expires_at, key_type, account_id, created_at
       ), d AS (
         INSERT INTO aegis_api_key_details (api_key_id, ai_context_level, provider_name)
         SELECT id, $10, $11 FROM k
         RETURNING ai_context_level
       )
       SELECT k.id, k.name, k.key_prefix, to_jsonb(k.scopes) AS permissions, k.scopes,
              k.rate_limit_per_minute AS rate_limit, k.expires_at,
              d.ai_context_level, k.key_type, k.account_id AS key_owner_user_id,
              k.created_at
         FROM k, d`,
      [
        orgId,
        data.name,
        hash,
        prefix,
        grantedScopes,
        data.rate_limit || null, // 0 = no limit (NULL)
        expiresAt.toISOString(),
        data.key_type,
        userId,
        data.ai_context_level,
        data.key_type === 'vendor' ? data.partner_label ?? null : null,
      ],
    )

    return NextResponse.json(
      {
        ...row,
        api_key: fullKey,
        granted: grantedScopes,
        dropped: [],
        message: 'Store this key securely. It will not be shown again.',
      },
      { status: 201 },
    )
  } catch (error) {
    if (isNoOrgError(error)) return noOrgResponse()
    const refused = apiKeyWriteRefusal(error)
    if (refused) return NextResponse.json({ error: refused.message }, { status: refused.status })
    console.error('Failed to create API key:', error)
    return NextResponse.json({ error: 'Failed to create API key' }, { status: 500 })
  }
}
