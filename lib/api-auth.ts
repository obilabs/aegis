import { auth } from '@/lib/auth'
import { getOrgId } from '@/lib/org'
import { pool, queryOne } from '@/lib/db'
import { hashApiKey } from '@/lib/api-keys'
import { isPermission, type AegisPermission } from '@obilabs/core'
import { keyTypeAllowedOnPath } from '@/lib/key-type-paths'
import { getUserPermissions } from '@/lib/permissions'
import { intersectScopes, userMaxScopes } from '@/lib/api-key-scopes'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Auth context returned by every successful authentication path. The
 * `permissions` array is what the caller may do on this request: a key's
 * scopes (a personal key's capped by its owner's current role), or, for a
 * session, the account's role permissions. requireScope checks it the same
 * way for both.
 */
export type KeyType = 'personal' | 'service' | 'vendor' | 'mtp_pairing'

export interface ApiAuthContext {
  userId: string
  orgId: string
  /** API-key id, present only for key-based auth paths. */
  keyId?: string
  /** Granted permissions for THIS request (key scopes or the session's role). */
  permissions: AegisPermission[]
  /** Which authentication path validated this request. */
  authMethod: 'aegis_bearer' | 'session'
  /**
   * The api_keys.key_type for the key that authenticated this request.
   * Used by requireScope to enforce the per-call action headers on
   * vendor and mtp_pairing keys. Absent for session auth.
   */
  keyType?: KeyType
  /**
   * api_keys.account_id — the account a personal key belongs to. NULL for
   * org-owned keys (service, vendor, mtp_pairing).
   */
  keyOwnerUserId?: string | null
}

/**
 * Fire-and-forget per-call API-key audit. Phase 1 MVP — logs what's known at
 * requireScope time (api_key_id, org, user, method, path, required_scope,
 * scope_granted, request_ip). Status code and duration_ms are NULL for now;
 * Phase 2 can add a middleware that fills them post-response. Failures are
 * swallowed — audit must never block the request.
 */
export function logApiKeyCall(opts: {
  apiKeyId: string
  organizationId: string
  userId: string
  method: string
  path: string
  requiredScope: AegisPermission | null
  scopeGranted: boolean
  requestIp: string | null
  userAgent: string | null
  /** Set only when requireScope itself returns a response (e.g., 403). */
  statusCode?: number | null
  /**
   * Action headers captured from the request. NULL for personal and
   * service keys, and for vendor / mtp_pairing keys when the request
   * omitted the headers (which would have been rejected
   * earlier with 412 — the call still gets a row so forensic queries
   * can see attempted-without-context patterns).
   */
  actingUserEmail?: string | null
  actionTicketRef?: string | null
}): void {
  const insert = () =>
    pool.query(
      `INSERT INTO api_key_usage_logs
         (api_key_id, organization_id, user_id, method, path, status_code,
          required_scope, scope_granted, request_ip, user_agent,
          acting_user_email, action_ticket_ref)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        opts.apiKeyId,
        opts.organizationId,
        opts.userId,
        opts.method,
        opts.path,
        opts.statusCode ?? null,
        opts.requiredScope,
        opts.scopeGranted,
        opts.requestIp,
        opts.userAgent,
        opts.actingUserEmail ?? null,
        opts.actionTicketRef ?? null,
      ],
    )
  insert()
    .catch(async (err) => {
      // The table is partitioned by month. When the current month has no
      // partition yet the insert fails; create it and try once more so the
      // row is not lost.
      if (!isMissingPartition(err)) throw err
      await pool.query(
        `SELECT _ensure_api_key_usage_partition(date_trunc('month', now())::date)`,
      )
      await insert()
    })
    .catch((err) => {
      console.error('[api-auth] api_key_usage_logs insert failed:', err.message)
    })
}

function isMissingPartition(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null
  return (
    e?.code === '23514' &&
    typeof e.message === 'string' &&
    e.message.includes('no partition of relation')
  )
}

/**
 * Coerce a `text[]` column from `api_keys.scopes` into a typed `AegisPermission[]`,
 * dropping any unknown values. Logs unknown scopes so DB drift is visible.
 */
function toApiScopes(raw: unknown, keyId: string): AegisPermission[] {
  if (!Array.isArray(raw)) return []
  const valid: AegisPermission[] = []
  for (const s of raw) {
    if (isPermission('aegis', s)) {
      valid.push(s)
    } else {
      console.warn(
        `[api-auth] Dropping unknown scope on api_keys.id=${keyId}: ${JSON.stringify(s)}`
      )
    }
  }
  return valid
}

/**
 * Validates an external API request. Order of precedence:
 *   1. Aegis Bearer key  (Authorization: Bearer aegis_...)  — the key's scopes
 *   2. Session cookie                                         — the account's role
 *
 * The Better Auth `apiKey` plugin path is intentionally absent — Phase 1 (D7)
 * collapses to a single `api_keys` table; the parallel system is dropped.
 *
 * Usage in /api/v1/* routes: prefer `requireScope(req, 'tickets:read')` over
 * calling this directly. Routes that genuinely don't need a scope (rare) can
 * call `validateApiRequest` and skip the check.
 */
export async function validateApiRequest(
  request: NextRequest
): Promise<ApiAuthContext | NextResponse> {
  try {
    const authHeader = request.headers.get('authorization')
    if (authHeader?.startsWith('Bearer aegis_')) {
      const token = authHeader.slice(7)
      const hash = hashApiKey(token)
      const key = await queryOne<{
        id: string
        organization_id: string
        created_by: string | null
        revoked_at: string | null
        expires_at: string | null
        scopes: string[] | null
        key_type: KeyType
        account_id: string | null
        paired_at: string | null
      }>(
        `SELECT id, organization_id, created_by, revoked_at,
                expires_at, scopes, key_type, account_id, paired_at
         FROM api_keys WHERE key_hash = $1`,
        [hash]
      )
      if (!key || key.revoked_at) {
        return NextResponse.json({ error: 'Invalid or revoked API key' }, { status: 401 })
      }
      if (key.expires_at && new Date(key.expires_at) < new Date()) {
        return NextResponse.json({ error: 'API key has expired' }, { status: 401 })
      }

      // Owner gate: a personal key works only while its account is
      // active. This closes the NIST AC-12 window where the holder of a
      // personal key whose account was suspended (by hand or by a cascade
      // revocation) would still authenticate until the key's own expiry.
      // Org-owned keys (service, vendor, mtp_pairing) have no account; a
      // cascade revokes those directly.
      if (key.account_id) {
        const owner = await queryOne<{ status: string }>(
          `SELECT status FROM accounts WHERE id = $1 LIMIT 1`,
          [key.account_id]
        )
        if (owner?.status !== 'active') {
          return NextResponse.json(
            { error: 'API key owner is not active' },
            { status: 401 }
          )
        }
      }

      // Path scoping by key type (audit C4). Enforced here — the single
      // resolution point every bearer flow passes through — so a restricted
      // key type (e.g. mtp_pairing, confined to /api/v1/mtp/*) cannot
      // reach a disallowed endpoint regardless of how that route wires auth,
      // and /api/v1/mtp/* takes only pairing keys.
      if (!keyTypeAllowedOnPath(key.key_type, new URL(request.url).pathname)) {
        return NextResponse.json(
          {
            error: 'forbidden_for_key_type',
            message: `A ${key.key_type} key is not permitted on this endpoint.`,
          },
          { status: 403 }
        )
      }

      // A pairing key works only once its handshake succeeded (paired_at,
      // set by completeHandshake in lib/mtp-pairings.ts). POST
      // /api/v1/mtp/handshake does not come through here. So a key that was
      // never paired, inside its window or after it closed, reaches no MTP
      // endpoint; the customer revokes it.
      if (key.key_type === 'mtp_pairing' && !key.paired_at) {
        return NextResponse.json(
          {
            error: 'not_paired',
            message: 'This pairing key has not completed its handshake. Call POST /api/v1/mtp/handshake first.',
          },
          { status: 403 }
        )
      }

      // A personal key acts as its owner, and never for more than the owner
      // may do now: its scopes are cut to the owner's current role at every
      // use, so taking a permission off the role takes it off the key too.
      // An org-owned key acts as the account that issued it.
      let permissions = toApiScopes(key.scopes, key.id)
      if (key.key_type === 'personal' && key.account_id) {
        permissions = intersectScopes(permissions, await userMaxScopes(key.account_id)).granted
      }
      return {
        userId: (key.account_id ?? key.created_by) as string,
        orgId: key.organization_id,
        keyId: key.id,
        permissions,
        authMethod: 'aegis_bearer',
        keyType: key.key_type,
        keyOwnerUserId: key.account_id,
      }
    }

    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json(
        { error: 'Unauthorized. Provide Authorization: Bearer <key> or session cookie.' },
        { status: 401 }
      )
    }
    const orgId = await getOrgId()
    // A session gets the account's role permissions (none unless the account
    // is active), checked by requireScope exactly like a key's scopes.
    const role = await getUserPermissions(session.user.id)
    return {
      userId: session.user.id,
      orgId,
      permissions: role.permissions,
      authMethod: 'session',
    }
  } catch (error) {
    console.error('API auth error:', error)
    // A lookup that threw (database unavailable, pool timeout) is not a
    // verdict on the credential. Answer 503 so callers retry; a 401 here
    // tells an integration such as MTP that its key was revoked, and it
    // stops polling until someone re-pairs.
    return NextResponse.json(
      { error: 'Authentication temporarily unavailable' },
      { status: 503, headers: { 'Retry-After': '30' } },
    )
  }
}

/**
 * Does this caller act as one person (a session, or a personal key)? Such a
 * caller sees only what that person may see: list endpoints apply the
 * account's ticket access. Org-owned keys act for the organization.
 */
export function actsAsAccount(ctx: Pick<ApiAuthContext, 'authMethod' | 'keyType'>): boolean {
  return ctx.authMethod === 'session' || ctx.keyType === 'personal'
}
