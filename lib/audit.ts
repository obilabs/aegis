import { pool } from '@/lib/db'

type ActionCategory = 'create' | 'update' | 'delete' | 'view' | 'login' | 'logout' | 'export' | 'settings'

/**
 * Auth lifecycle events that Better Auth `hooks.after` propagates into the
 * audit log: sign-in, sign-out and the credential-handling chain required by
 * auth-foundations Phase 1 (D8). Names are `<thing>.<verb>` (core audit format).
 */
export type AuthLifecycleAction =
  | 'auth.sign_in'
  | 'auth.sign_out'
  | 'auth.sign_in.failure'
  | 'auth.sign_up'
  | 'auth.otp.send'
  | 'auth.otp.verify'
  | 'auth.password.reset'
  | 'api_key.create'
  | 'api_key.revoke'
  | 'api_key.rotate'
  | 'auth.two_factor.challenge'
  | 'auth.two_factor.setup'
  | 'auth.two_factor.enable'
  | 'auth.two_factor.disable'
  | 'auth.two_factor.failure'
  | 'auth.passkey.add'
  | 'auth.passkey.remove'
  | 'auth.passkey.failure'
  | 'auth.password.change'

const AUTH_ACTION_CATEGORY: Record<AuthLifecycleAction, ActionCategory> = {
  'auth.sign_in': 'login',
  'auth.sign_out': 'logout',
  'auth.sign_in.failure': 'login',
  'auth.sign_up': 'create',
  'auth.otp.send': 'login',
  'auth.otp.verify': 'login',
  'auth.password.reset': 'update',
  'api_key.create': 'create',
  'api_key.revoke': 'delete',
  'api_key.rotate': 'update',
  'auth.two_factor.challenge': 'login',
  'auth.two_factor.setup': 'settings',
  'auth.two_factor.enable': 'settings',
  'auth.two_factor.disable': 'settings',
  'auth.two_factor.failure': 'login',
  'auth.passkey.add': 'create',
  'auth.passkey.remove': 'delete',
  'auth.passkey.failure': 'login',
  'auth.password.change': 'update',
}

/** Every sign-in lifecycle action, for the audit name check. */
export const AUTH_ACTIONS = Object.keys(AUTH_ACTION_CATEGORY) as AuthLifecycleAction[]

/** An audit action name: `<thing>.<verb>`, the format the core audit log accepts. */
export type AuditAction = `${string}.${string}`

/** The api_keys.key_type values (lib/api-auth.ts). */
type KeyType = 'personal' | 'service' | 'vendor' | 'mtp_pairing'

/**
 * Who did it. Recorded in core `audit_logs` as actor_type / actor_id /
 * actor_email:
 *
 *  - `account`: a signed-in person (a session). actor_id = the account.
 *    With no account but an email (a failed sign-in for an unknown address)
 *    actor_id is NULL and actor_email holds the address tried. Neither is
 *    recorded as `system`.
 *  - `api_key`: a request made with an API key. actor_id = the key. The person
 *    behind it goes in actor_email: a personal key's owner, or for a vendor or
 *    MTP pairing key the person the caller named in X-Aegis-Acting-User-Email.
 *    The key type, that person's account (when there is one) and the
 *    X-Aegis-Action-Ticket go in changes_after._audit.
 *  - `system`: Aegis itself (retention purge, scheduled work).
 */
export type AuditActor =
  | { type: 'account'; accountId: string | null; email?: string | null }
  | {
      type: 'api_key'
      keyId: string
      keyType: KeyType
      /** The person's account: a personal key's owner, or the account the asserted email belongs to. */
      accountId?: string | null
      /** The asserted acting person (vendor / MTP pairing keys). */
      email?: string | null
      actionTicket?: string | null
    }
  | { type: 'system' }

interface AuditOptions {
  orgId: string
  /** The acting account (a session). Ignored when `actor` is given. */
  userId?: string | null
  actor?: AuditActor
  action: AuditAction
  actionCategory: ActionCategory
  /** Stored as audit_logs.target_type / target_id / target_name. */
  entityType: string
  entityId?: string
  entityName?: string
  /** Stored as audit_logs.changes_before / changes_after. */
  oldValues?: Record<string, unknown>
  newValues?: Record<string, unknown>
  actorIp?: string | null
  /** false = outcome 'failure'; errorMessage goes in changes_after._audit.error. */
  success?: boolean
  errorMessage?: string
}

/**
 * Extract client IP address from request headers.
 * nginx sets X-Real-IP and X-Forwarded-For.
 */
export function getClientIp(headers: Headers): string | null {
  return (
    headers.get('x-real-ip') ||
    headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    null
  )
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const uuidOrNull = (v: string | null | undefined): string | null => (v && UUID_RE.test(v) ? v : null)

/**
 * The actor for a request authenticated by lib/api-auth.ts: a session is the
 * account; a key is the key, with the person behind it.
 */
export function apiAuditActor(
  ctx: { userId: string; authMethod: 'aegis_bearer' | 'session'; keyId?: string; keyType?: KeyType; keyOwnerUserId?: string | null },
  headers?: Headers,
): AuditActor {
  if (ctx.authMethod !== 'aegis_bearer' || !ctx.keyId || !ctx.keyType) {
    return { type: 'account', accountId: ctx.userId }
  }
  const asserted = ctx.keyType === 'vendor' || ctx.keyType === 'mtp_pairing'
  return {
    type: 'api_key',
    keyId: ctx.keyId,
    keyType: ctx.keyType,
    accountId: ctx.keyType === 'personal' ? ctx.keyOwnerUserId ?? null : null,
    email: asserted ? headers?.get('x-aegis-acting-user-email')?.trim() || null : null,
    actionTicket: asserted ? headers?.get('x-aegis-action-ticket')?.trim() || null : null,
  }
}

/**
 * One INSERT into core `audit_logs`. The chain columns (chain_seq,
 * hash_version, previous_hash, record_hash, created_at) are absent: core's
 * BEFORE INSERT trigger sets them and is the only thing entitled to.
 *
 * $2 actor kind ('account' | 'api_key' | 'system'), $3 the key id, $4 the
 * account to look up (session account, personal-key owner or the acting
 * person's account), $5 an email given by the caller. actor_ip goes through
 * aegis_inet_or_null: a forwarded-for header is whatever the client sent.
 */
export const AUDIT_INSERT_SQL = `INSERT INTO audit_logs (
     organization_id, actor_type, actor_id, actor_email, actor_ip,
     action, action_category, target_type, target_id, target_name,
     changes_before, changes_after, outcome)
   SELECT $1,
          CASE WHEN $2::text = 'api_key' THEN 'api_key'
               WHEN $2::text = 'account' AND (ac.id IS NOT NULL OR $5::text IS NOT NULL) THEN 'account'
               ELSE 'system' END,
          CASE WHEN $2::text = 'api_key' THEN $3::uuid
               WHEN $2::text = 'account' THEN ac.id END,
          CASE WHEN $2::text = 'system' THEN NULL ELSE COALESCE($5::text, ac.email) END,
          aegis_inet_or_null($6),
          $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14
     FROM (SELECT 1) AS one
     LEFT JOIN accounts ac ON ac.id = $4::uuid
   RETURNING id`

/** The parameters for AUDIT_INSERT_SQL. */
export function auditInsertParams(opts: AuditOptions & { actorEmail?: string | null }): unknown[] {
  const actor: AuditActor = opts.actor
    ?? (opts.userId ? { type: 'account', accountId: opts.userId, email: opts.actorEmail ?? null } : { type: 'system' })

  const context: Record<string, unknown> = {}
  if (actor.type === 'api_key') {
    context.key_type = actor.keyType
    if (actor.accountId) context.acting_account_id = actor.accountId
    if (actor.actionTicket) context.action_ticket = actor.actionTicket
  }
  if (opts.errorMessage) context.error = opts.errorMessage
  const after = Object.keys(context).length > 0
    ? { ...(opts.newValues ?? {}), _audit: context }
    : opts.newValues ?? null

  return [
    opts.orgId,
    actor.type,
    actor.type === 'api_key' ? actor.keyId : null,
    actor.type === 'system' ? null : uuidOrNull(actor.accountId),
    actor.type === 'system' ? null : actor.email ?? opts.actorEmail ?? null,
    opts.actorIp || null,
    opts.action,
    opts.actionCategory,
    opts.entityType,
    opts.entityId ?? null,
    opts.entityName ?? null,
    opts.oldValues ? JSON.stringify(opts.oldValues) : null,
    after ? JSON.stringify(after) : null,
    opts.success === false ? 'failure' : 'success',
  ]
}

/**
 * Log a sign-in lifecycle event. Fire-and-forget.
 * The account is found from its id or the email; the organization from the
 * account, else the single organization of this install.
 */
export function logAuthEvent(opts: {
  email?: string
  userId?: string
  action: AuthLifecycleAction
  method?: string       // 'email' | 'google' | 'api_key' | 'otp_sign-in' | etc.
  actorIp?: string | null
  success?: boolean
  errorMessage?: string
  userAgent?: string | null
  /** Optional payload — e.g., key id for api_key_*, OTP type for otp_*. */
  metadata?: Record<string, unknown>
}): void {
  const { email, userId, action, method, actorIp, success = true, errorMessage, userAgent, metadata } = opts

  const lookupAndInsert = async () => {
    const byId = uuidOrNull(userId)
      ? await pool.query('SELECT id, email, organization_id FROM accounts WHERE id = $1', [userId])
      : null
    const row = byId?.rows[0] ?? (email
      ? (await pool.query(
          `SELECT id, email, organization_id FROM accounts
            WHERE lower(email) = lower($1) ORDER BY (status = 'deleted'), created_at LIMIT 1`,
          [email],
        )).rows[0]
      : undefined)

    let orgId: string | null = row?.organization_id ?? null
    // Fall back to the single org (single-tenant install).
    if (!orgId) {
      const org = await pool.query('SELECT id FROM organizations ORDER BY created_at LIMIT 1')
      orgId = org.rows[0]?.id || null
    }
    // During initial setup, no organization exists yet — skip audit logging.
    if (!orgId) return

    await pool.query(AUDIT_INSERT_SQL, auditInsertParams({
      orgId,
      // A failed sign-in for an unknown email still records the email tried.
      actor: { type: 'account', accountId: row?.id ?? null, email: email || row?.email || null },
      action,
      actionCategory: AUTH_ACTION_CATEGORY[action],
      entityType: 'session',
      entityName: method || undefined,
      newValues: { method, userAgent: userAgent?.substring(0, 200), ...(metadata || {}) },
      actorIp,
      success,
      errorMessage,
    }))
  }

  lookupAndInsert().catch(err => {
    console.error('[audit] Failed to log auth event:', err.message)
  })
}

/**
 * Log an audit event. Fire-and-forget — never throws.
 * Call without await so it doesn't block the response.
 */
export function logAudit(opts: AuditOptions): void {
  pool.query(AUDIT_INSERT_SQL, auditInsertParams(opts)).catch(err => {
    console.error('[audit] Failed to log event:', err.message)
  })
}

/**
 * Append an audit row ON A CALLER-SUPPLIED CLIENT, inside the caller's
 * transaction. Awaited, and it THROWS: either the row is written or the
 * caller's transaction does not commit. Returns the audit_logs id, so a
 * caller can link to it (lib/cascade-revoke.ts).
 *
 * ## Why this exists next to `logAudit`
 *
 * `logAudit` is fire-and-forget by design — it returns `void`, writes on the
 * module pool (so always in a transaction of its own) and swallows its own
 * failure into a console line. For "a technician viewed a ticket" that is the
 * right trade: the audit row is a nice-to-have and must never slow or break
 * the request.
 *
 * For an IRREVERSIBLE operation it is the failure mode itself. A hard delete
 * whose audit write silently failed is exactly the state the audit log exists
 * to prevent — the data is gone and nothing says what went or who asked. And
 * because `logAudit` writes on a different connection, even a SUCCESSFUL write
 * is not ordered against the operation.
 *
 * So destructive routes pass their own client and get the guarantee
 * `lib/retention-purge.ts`, `lib/cascade-revoke.ts` and `lib/mtp-write.ts`
 * hold: the row and the change commit together, or neither does.
 *
 * An INSERT reporting zero affected rows is treated as a failure: a
 * destructive route must not proceed on the strength of a reported success.
 */
export async function logAuditOnClient(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null; rows?: Array<{ id?: string }> }> },
  opts: AuditOptions & { actorEmail?: string | null },
): Promise<string> {
  const res = await client.query(AUDIT_INSERT_SQL, auditInsertParams(opts))
  if (res.rowCount !== 1) {
    throw new Error(
      `[audit] Audit row for '${opts.action}' was not written (INSERT affected ${res.rowCount} rows); ` +
      `the caller's transaction must not commit.`
    )
  }
  return res.rows?.[0]?.id ?? ''
}
