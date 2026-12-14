/**
 * The recovery account (@obilabs/core 0.8.0): the way back in when every
 * owner is locked out. One account per organization holding only core's
 * built-in `recovery` role: password plus a second factor used in the same
 * session, never SSO, never an email code. It has three powers and nothing
 * else (RECOVERY_POWERS), each a core function taking the id of its live
 * session:
 *
 *   1. reset the sign-in of an owner or admin (sessions end; password,
 *      two-factor and passkeys removed), after which Aegis emails the target a
 *      set-password link;
 *   2. move an owner onto the provider of the owner's own domain rule, or
 *      back to password;
 *   3. make an existing staff admin owner while fewer than 2 owners remain.
 *
 * Aegis gives the role no permissions, and refuses its sessions everywhere
 * else: auth.api.getSession() answers null for them (withoutRecoverySessions,
 * wired in lib/auth.ts), so every guard sees nobody signed in. Only the
 * recovery routes (requireRecoverySession) read its session.
 *
 * Core audits every recovery sign-in and action (action_category
 * `recovery`). sendRecoveryAlerts() emails every active owner and admin
 * (core_recovery_alert_recipients) once per row, and the portal shows the
 * recent rows as a banner to owners and admins.
 *
 * Owners set it up on Settings > Emergency access: create the account (a
 * set-password link), the holder turns on two-factor, then an owner makes it
 * the emergency account (core grants the role only to an account holding no
 * role, pinned to password, with no API key). Owners remove or replace it
 * (core_remove_recovery_account).
 */
import pg, { type Pool, type PoolClient } from 'pg'
import { RECOVERY_POWERS, RECOVERY_TEST_INTERVAL_DAYS, type RecoveryStatus, type SecurityRecommendation } from '@obilabs/core'

type Db = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>
/** Any client a caller passes in (a pool, a transaction's client, a test's). */
type QueryDb = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> }

export { RECOVERY_TEST_INTERVAL_DAYS }

/** True when the account holds the recovery role (core_account_holds_recovery). */
export async function holdsRecovery(db: Db, accountId: string): Promise<boolean> {
  const r = await db.query<{ holds: boolean }>('SELECT core_account_holds_recovery($1::uuid) AS holds', [accountId])
  return r.rows[0]?.holds === true
}

type SessionReply = { user?: { id?: string } | null } | null | undefined

/**
 * Wraps Better Auth's server-side getSession so a recovery account's session
 * reads as nobody signed in. The recovery routes use the unwrapped one.
 */
export function withoutRecoverySessions<F extends (...args: never[]) => Promise<unknown>>(
  getSession: F,
  db: () => Db,
): F {
  const wrapped = async (...args: Parameters<F>) => {
    const reply = await getSession(...args)
    const accountId = (reply as SessionReply)?.user?.id
    if (accountId && (await holdsRecovery(db(), accountId))) return null
    return reply
  }
  return wrapped as unknown as F
}

/** The organization's recovery account, or null (core_recovery_status; core's recovery.get reply). */
export async function recoveryStatus(db: Db, orgId: string): Promise<RecoveryStatus> {
  const r = await db.query(
    `SELECT account_id, email, status, has_second_factor,
            to_char(last_tested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS last_tested_at, test_due
       FROM core_recovery_status($1)`,
    [orgId],
  )
  return (r.rows[0] as RecoveryStatus | undefined) ?? null
}

/** What the security recommendations page shows (core_security_recommendations). */
export async function securityRecommendations(db: Db, orgId: string): Promise<SecurityRecommendation[]> {
  const r = await db.query<SecurityRecommendation>(
    'SELECT code, detail FROM core_security_recommendations($1) ORDER BY code',
    [orgId],
  )
  return r.rows
}

/**
 * What a recovery power refused, as a reply status: core raises 42501 (not
 * allowed: the session, the target or the owner limit), P0002 (no such
 * account) or 23514 (that provider is not one the owner may move to).
 */
export function recoveryRefusal(err: unknown): { status: 403 | 404 | 409; code: string; message: string } | null {
  const code = (err as { code?: string } | null)?.code
  if (code === 'P0002') return { status: 404, code: 'not_found', message: 'Account not found' }
  if (code === '42501') return { status: 403, code: 'forbidden', message: 'The emergency account may not do that.' }
  if (code === '23514') {
    return { status: 409, code: 'conflict', message: 'An owner moves to password, or to the sign-in provider of their own email domain.' }
  }
  return null
}

/** Power 1 (core_recovery_reset_sign_in): returns how many sessions ended. */
export async function recoveryResetSignIn(db: Db, sessionId: string, targetId: string): Promise<number> {
  const r = await db.query<{ ended: number }>(`SELECT ${RECOVERY_POWERS.reset_sign_in}($1, $2::uuid) AS ended`, [sessionId, targetId])
  return r.rows[0]?.ended ?? 0
}

/** Power 2 (core_recovery_set_owner_sign_in_provider). */
export async function recoverySetOwnerProvider(db: Db, sessionId: string, targetId: string, providerId: string): Promise<void> {
  await db.query(`SELECT ${RECOVERY_POWERS.set_owner_sign_in_provider}($1, $2::uuid, $3::uuid)`, [sessionId, targetId, providerId])
}

/** Power 3 (core_recovery_grant_owner): the grant row. */
export async function recoveryGrantOwner(
  db: Db,
  sessionId: string,
  targetId: string,
): Promise<{ account_id: string; role_id: string; granted_by: string | null; granted_at: string }> {
  const r = await db.query(
    `SELECT g.account_id, g.role_id, g.granted_by,
            to_char(g.granted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS granted_at
       FROM ${RECOVERY_POWERS.grant_owner}($1, $2::uuid) g`,
    [sessionId, targetId],
  )
  return r.rows[0]
}

/**
 * The owners and admins the recovery account may act on, with what each may
 * be moved to: password, and the enabled provider of the owner's own domain
 * rule (power 2 is for owners only).
 */
export async function recoveryTargets(db: Db, orgId: string) {
  const r = await db.query(
    `SELECT a.id, a.email, a.name, a.status,
            core_account_holds_owner(a.id) AS is_owner,
            p.id AS provider_id, p.provider_key, p.name AS provider_name,
            (SELECT COALESCE(json_agg(json_build_object('id', x.id, 'key', x.provider_key, 'name', x.name) ORDER BY x.kind), '[]'::json)
               FROM sign_in_providers x
              WHERE x.organization_id = a.organization_id AND x.enabled
                AND (x.kind = 'password' OR x.id IS NOT DISTINCT FROM (core_sign_in_domain_for(a.organization_id, a.email)).provider_id)
            ) AS providers
       FROM accounts a
       JOIN sign_in_providers p ON p.id = a.sign_in_provider_id
      WHERE a.organization_id = $1 AND a.status <> 'deleted'
        AND core_account_holds_admin(a.id) AND NOT core_account_holds_recovery(a.id)
      ORDER BY core_account_holds_owner(a.id) DESC, a.email`,
    [orgId],
  )
  return r.rows as Array<{
    id: string; email: string; name: string | null; status: string; is_owner: boolean
    provider_id: string; provider_key: string; provider_name: string
    providers: Array<{ id: string; key: string; name: string }>
  }>
}

/**
 * The recovery rows no administrator has acknowledged yet, newest first, for
 * the banner. A row stays until it is acknowledged, however old and whether
 * or not its email went; `emailed` says whether it did.
 */
export async function unacknowledgedRecoveryActivity(db: Db, orgId: string) {
  const r = await db.query(
    `SELECT l.id, l.action, l.actor_email, l.target_name, host(l.actor_ip) AS actor_ip,
            to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
            EXISTS (SELECT 1 FROM aegis_recovery_alerts x WHERE x.audit_log_id = l.id) AS emailed
       FROM audit_logs l
      WHERE l.organization_id = $1 AND l.action_category = 'recovery'
        AND NOT EXISTS (SELECT 1 FROM aegis_recovery_acknowledgements k WHERE k.audit_log_id = l.id)
      ORDER BY l.chain_seq DESC
      LIMIT 50`,
    [orgId],
  )
  return r.rows as Array<{ id: string; action: string; actor_email: string | null; target_name: string | null; actor_ip: string | null; created_at: string; emailed: boolean }>
}

/**
 * An administrator has seen the recovery rows up to and including `upTo`:
 * each is marked acknowledged by them. Returns how many.
 */
export async function acknowledgeRecoveryActivity(db: Db, orgId: string, accountId: string, upTo: string): Promise<number> {
  const r = await db.query(
    `INSERT INTO aegis_recovery_acknowledgements (audit_log_id, organization_id, acknowledged_by)
     SELECT l.id, l.organization_id, $3 FROM audit_logs l
      WHERE l.organization_id = $1 AND l.action_category = 'recovery'
        AND l.chain_seq <= (SELECT chain_seq FROM audit_logs WHERE id = $2 AND organization_id = $1)
     ON CONFLICT DO NOTHING`,
    [orgId, upTo, accountId],
  )
  return r.rowCount ?? 0
}

/** Plain-language line for one recovery row (alerts and the banner). */
export function describeRecoveryAction(action: string, target: string | null): string {
  switch (action) {
    case 'recovery.sign_in_started': return 'The emergency account entered its password and is waiting for its second factor.'
    case 'recovery.sign_in': return 'The emergency account signed in.'
    case 'recovery.reset_sign_in': return `The emergency account reset the sign-in of ${target ?? 'an account'}.`
    case 'recovery.set_sign_in_provider': return `The emergency account changed how ${target ?? 'an owner'} signs in.`
    case 'recovery.grant_owner': return `The emergency account made ${target ?? 'an admin'} an owner.`
    case 'recovery.account_granted': return `${target ?? 'An account'} was made the emergency account.`
    case 'recovery.account_removed': return `${target ?? 'An account'} is no longer the emergency account.`
    case 'recovery.account_suspended': return `The emergency account (${target ?? 'unknown'}) was suspended.`
    case 'recovery.account_unsuspended': return `The emergency account (${target ?? 'unknown'}) was unsuspended.`
    case 'recovery.person_deleted': return `The emergency account's person (${target ?? 'unknown'}) was deleted, and the account suspended.`
    default: return 'The emergency account was used.'
  }
}

/**
 * A change an owner made to the emergency account outside Settings >
 * Emergency access (suspend, unsuspend, its person deleted): one recovery
 * audit row in the caller's transaction, so it is alerted like the rest.
 * Writes nothing for any other account. Returns whether it wrote one.
 */
export async function auditRecoveryAccountChange(
  db: QueryDb, actorId: string, action: 'recovery.account_suspended' | 'recovery.account_unsuspended' | 'recovery.person_deleted',
  accountId: string, address: string | null,
): Promise<boolean> {
  const holds = await db.query('SELECT core_account_holds_recovery($1::uuid) AS holds', [accountId])
  if (holds.rows[0]?.holds !== true) return false
  await db.query('SELECT core_audit_recovery($1, $2, $3, NULL, NULL, $4)', [actorId, action, accountId, address])
  return true
}

/** Is this person's account the emergency account? */
export async function personIsEmergencyAccount(db: QueryDb, personId: string): Promise<boolean> {
  const r = await db.query(
    `SELECT 1 FROM accounts WHERE person_id = $1 AND status <> 'deleted' AND core_account_holds_recovery(id)`, [personId])
  return (r.rowCount ?? 0) > 0
}

/** The subject of one alert email. */
export function recoveryAlertSubject(action: string): string {
  switch (action) {
    case 'recovery.sign_in_started':
    case 'recovery.sign_in': return 'Aegis: the emergency account signed in'
    case 'recovery.reset_sign_in':
    case 'recovery.set_sign_in_provider':
    case 'recovery.grant_owner': return 'Aegis: the emergency account was used'
    case 'recovery.account_granted': return 'Aegis: an emergency account was set up'
    case 'recovery.account_removed': return 'Aegis: the emergency account was removed'
    case 'recovery.account_suspended': return 'Aegis: the emergency account was suspended'
    case 'recovery.account_unsuspended': return 'Aegis: the emergency account was unsuspended'
    case 'recovery.person_deleted': return "Aegis: the emergency account's person was deleted"
    default: return 'Aegis: emergency account activity'
  }
}

export type RecoveryAlert = { to: string; subject: string; text: string; html: string; auditLogId: string }

/**
 * Emails every active owner and admin about each recovery audit row not yet
 * alerted. A row counts as alerted (a row in aegis_recovery_alerts) only once
 * every recipient's email is queued: `send` returns the queue's job id, and
 * null or a throw leaves the row pending for the next sweep. Each row is its
 * own transaction, so one failure never stops the others, and the claim's
 * unique key makes a second sweep running at the same time wait and skip it.
 * Called after every recovery sign-in and action, at startup and every five
 * minutes. Returns how many rows it alerted.
 */
export async function sendRecoveryAlerts(
  db: Pool | PoolClient | Pick<PoolClient, 'query'>,
  send: (mail: RecoveryAlert) => Promise<unknown>,
): Promise<number> {
  const pending = await db.query<{ id: string }>(
    `SELECT l.id FROM audit_logs l
      WHERE l.action_category = 'recovery' AND l.organization_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM aegis_recovery_alerts x WHERE x.audit_log_id = l.id)
      ORDER BY l.chain_seq`,
  )
  // A pool lends a connection per row; a single client (a test's, or a
  // PoolClient, which is a pg.Client) runs each row's transaction itself.
  const pooled = typeof (db as Partial<Pool>).connect === 'function' && !(db instanceof pg.Client)
  let n = 0
  for (const { id } of pending.rows) {
    const client = pooled ? await (db as Pool).connect() : (db as Pick<PoolClient, 'query'>)
    try {
      await client.query('BEGIN')
      const claim = await client.query(
        `INSERT INTO aegis_recovery_alerts (audit_log_id, organization_id)
         SELECT l.id, l.organization_id FROM audit_logs l WHERE l.id = $1
         ON CONFLICT DO NOTHING RETURNING audit_log_id`,
        [id],
      )
      if (claim.rowCount === 0) {
        await client.query('ROLLBACK')
        continue
      }
      const row = (await client.query(
        `SELECT l.id, l.organization_id, l.action, l.target_name, host(l.actor_ip) AS actor_ip,
                to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS at
           FROM audit_logs l WHERE l.id = $1`,
        [id],
      )).rows[0] as { id: string; organization_id: string; action: string; target_name: string | null; actor_ip: string | null; at: string }
      const recipients = await client.query<{ email: string }>('SELECT email FROM core_recovery_alert_recipients($1)', [row.organization_id])
      const line = describeRecoveryAction(row.action, row.target_name)
      const where = row.actor_ip ? ` from ${row.actor_ip}` : ''
      const text = `${line}\n\nWhen: ${row.at}${where}.\n\nIf nobody planned this, sign in, check the activity log, and remove or replace the emergency account on Settings > Emergency access.`
      const html = `<p>${escapeHtml(line)}</p><p>When: ${escapeHtml(row.at + where)}.</p><p>If nobody planned this, sign in, check the activity log, and remove or replace the emergency account on Settings &gt; Emergency access.</p>`
      let queued = true
      for (const { email } of recipients.rows) {
        const job = await send({ to: email, subject: recoveryAlertSubject(row.action), text, html, auditLogId: row.id })
        if (job == null) { queued = false; break }
      }
      if (!queued) {
        await client.query('ROLLBACK')
        console.error(`[recovery] alert for ${row.id} not queued; it is tried again at the next sweep`)
        continue
      }
      await client.query('COMMIT')
      n++
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      console.error('[recovery] alert failed; it is tried again at the next sweep:', err)
    } finally {
      if (pooled) (client as PoolClient).release()
    }
  }
  return n
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** sendRecoveryAlerts through the email queue; never throws (an alert failing must not fail the action). */
export async function alertRecoveryActivity(db: Pool | PoolClient | Pick<PoolClient, 'query'>): Promise<void> {
  try {
    const { queueEmail } = await import('@/lib/email-queue')
    await sendRecoveryAlerts(db, mail =>
      queueEmail({ to: mail.to, subject: mail.subject, html: mail.html, text: mail.text, type: 'system', priority: 'critical', relatedId: mail.auditLogId }),
    )
  } catch (err) {
    console.error('[recovery] alert failed:', err)
  }
}
