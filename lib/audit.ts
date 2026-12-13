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

interface AuditOptions {
  orgId: string
  userId: string
  action: AuditAction
  actionCategory: ActionCategory
  entityType: string
  entityId?: string
  entityName?: string
  oldValues?: Record<string, unknown>
  newValues?: Record<string, unknown>
  actorIp?: string | null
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

/**
 * Log an audit event. Fire-and-forget — never throws.
 * Call without await so it doesn't block the response.
 */
/**
 * Log a login or logout event. Fire-and-forget.
 * Looks up orgId/userId from email since these may not be available at call time.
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
  const category: ActionCategory = AUTH_ACTION_CATEGORY[action]

  // Look up the account and organization from the account id or the email.
  // The session's user id is the account id (Better Auth's user model is the
  // core accounts table).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  const lookupAndInsert = async () => {
    let resolvedUserId: string | null = null
    let resolvedEmail: string | null = email || null
    let orgId: string | null = null
    let actorName = resolvedEmail

    const byId = userId && UUID_RE.test(userId)
      ? await pool.query('SELECT id, email, name, organization_id FROM accounts WHERE id = $1', [userId])
      : null
    const row = byId?.rows[0] ?? (resolvedEmail
      ? (await pool.query(
          `SELECT id, email, name, organization_id FROM accounts
            WHERE lower(email) = lower($1) ORDER BY (status = 'deleted'), created_at LIMIT 1`,
          [resolvedEmail],
        )).rows[0]
      : undefined)
    if (row) {
      resolvedUserId = row.id
      resolvedEmail = resolvedEmail ?? row.email
      orgId = row.organization_id
      actorName = row.name || resolvedEmail
    }

    // Fall back to the single org (single-tenant install).
    if (!orgId) {
      const org = await pool.query('SELECT id FROM organizations ORDER BY created_at LIMIT 1')
      orgId = org.rows[0]?.id || null
    }

    // During initial setup, no organization exists yet — skip audit logging.
    if (!orgId) return

    await pool.query(
      `INSERT INTO audit_log (
        organization_id, actor_type, user_id, actor_name, actor_email, actor_ip,
        action, action_category, entity_type, entity_name,
        new_values, success, error_message
      ) VALUES ($1, 'user', $2, $3, $4, $5, $6, $7, 'session', $8, $9, $10, $11)`,
      [
        orgId,
        resolvedUserId,
        actorName,
        resolvedEmail,
        actorIp || null,
        action,
        category,
        method || null,
        JSON.stringify({ method, userAgent: userAgent?.substring(0, 200), ...(metadata || {}) }),
        success,
        errorMessage || null,
      ]
    )
  }

  lookupAndInsert().catch(err => {
    console.error('[audit] Failed to log auth event:', err.message)
  })
}

/**
 * Log an audit event. Fire-and-forget — never throws.
 * Call without await so it doesn't block the response.
 */
const AUDIT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function logAudit(opts: AuditOptions): void {
  const {
    orgId, userId, action, actionCategory, entityType,
    entityId, entityName, oldValues, newValues,
    actorIp, success = true, errorMessage,
  } = opts

  // Compute changed fields from old/new values
  let changedFields: string[] | null = null
  if (oldValues && newValues) {
    changedFields = Object.keys(newValues).filter(
      key => JSON.stringify(oldValues[key]) !== JSON.stringify(newValues[key])
    )
  }

  // The actor is an account id; its email and name come from accounts.
  const insert = async () => {
    let resolvedUserId: string | null = userId && AUDIT_UUID_RE.test(userId) ? userId : null
    let actorName: string | null = null
    let actorEmail: string | null = null
    if (resolvedUserId) {
      const u = await pool.query('SELECT email, name FROM accounts WHERE id = $1', [resolvedUserId])
      if (u.rows[0]) {
        actorEmail = u.rows[0].email
        actorName = u.rows[0].name || actorEmail
      } else {
        resolvedUserId = null
      }
    }

    await pool.query(
      `INSERT INTO audit_log (
        organization_id, actor_type, user_id, actor_name, actor_email, actor_ip,
        action, action_category, entity_type, entity_id, entity_name,
        old_values, new_values, changed_fields,
        success, error_message
      ) VALUES (
        $1, 'user', $2, $3, $4,
        $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
      )`,
    [
      orgId,
      resolvedUserId,
      actorName,
      actorEmail,
      actorIp || null,
      action,
      actionCategory,
      entityType,
      entityId || null,
      entityName || null,
      oldValues ? JSON.stringify(oldValues) : null,
      newValues ? JSON.stringify(newValues) : null,
      changedFields,
      success,
      errorMessage || null,
    ]
    )
  }

  insert().catch(err => {
    console.error('[audit] Failed to log event:', err.message)
  })
}

/**
 * Append an audit row ON A CALLER-SUPPLIED CLIENT, inside the caller's
 * transaction. Awaited, and it THROWS: either the row is written or the
 * caller's transaction does not commit.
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
 * is not ordered against the operation: the "Log BEFORE deleting" comment that
 * used to sit above an un-awaited call guaranteed nothing, and when the delete
 * then failed the committed row claimed a purge that never happened.
 *
 * So destructive routes pass their own client and get the guarantee
 * `lib/retention-purge.ts`, `lib/cascade-revoke.ts` and `lib/mtp-write.ts`
 * already hold: the row and the deletion commit together, or neither does.
 *
 * Two details that are not optional:
 *
 *   * The chain columns (`chain_seq`, `hash_version`, `previous_hash`,
 *     `record_hash`) are absent from the statement. Migration 099's
 *     BEFORE INSERT trigger fills them and it is the only thing entitled to.
 *   * An INSERT reporting zero affected rows is treated as a failure. That is
 *     the silent shape migration 099 was written to avoid (a rule that
 *     swallows the write and reports success), and a destructive route must
 *     not proceed on the strength of a reported success.
 */
export async function logAuditOnClient(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }> },
  opts: AuditOptions & { actorName?: string | null; actorEmail?: string | null },
): Promise<void> {
  const {
    orgId, userId, action, actionCategory, entityType,
    entityId, entityName, oldValues, newValues,
    actorIp, success = true, errorMessage,
    actorName, actorEmail,
  } = opts

  let changedFields: string[] | null = null
  if (oldValues && newValues) {
    changedFields = Object.keys(newValues).filter(
      key => JSON.stringify(oldValues[key]) !== JSON.stringify(newValues[key])
    )
  }

  const res = await client.query(
    `INSERT INTO audit_log (
       organization_id, actor_type, user_id, actor_name, actor_email, actor_ip,
       action, action_category, entity_type, entity_id, entity_name,
       old_values, new_values, changed_fields,
       success, error_message
     ) VALUES (
       $1, 'user', $2,
       -- Name the person as logAudit() does: given, else their account name,
       -- else the email (a NULL name shows as "System" in the Activity Log).
       COALESCE($3::text, (SELECT ac.name FROM accounts ac WHERE lower(ac.email) = lower($4::text) ORDER BY (ac.status = 'deleted') LIMIT 1), $4::text),
       $4,
       $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
     )`,
    [
      orgId,
      userId && AUDIT_UUID_RE.test(userId) ? userId : null,
      actorName ?? null,
      actorEmail ?? null,
      actorIp || null,
      action,
      actionCategory,
      entityType,
      entityId || null,
      entityName || null,
      oldValues ? JSON.stringify(oldValues) : null,
      newValues ? JSON.stringify(newValues) : null,
      changedFields,
      success,
      errorMessage || null,
    ],
  )

  if (res.rowCount !== 1) {
    throw new Error(
      `[audit] Audit row for '${action}' was not written (INSERT affected ${res.rowCount} rows); ` +
      `the caller's transaction must not commit.`
    )
  }
}
