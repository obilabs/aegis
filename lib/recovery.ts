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
import type { Pool, PoolClient } from 'pg'
import { RECOVERY_POWERS, RECOVERY_TEST_INTERVAL_DAYS, type RecoveryStatus, type SecurityRecommendation } from '@obilabs/core'

type Db = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>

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

/** The recent recovery rows (sign-ins and actions) for the owners' and admins' banner. */
export async function recentRecoveryActivity(db: Db, orgId: string, days = 14) {
  const r = await db.query(
    `SELECT id, action, actor_email, target_name, host(actor_ip) AS actor_ip,
            to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at
       FROM audit_logs
      WHERE organization_id = $1 AND action_category = 'recovery'
        AND created_at > now() - make_interval(days => $2)
      ORDER BY created_at DESC, chain_seq DESC
      LIMIT 20`,
    [orgId, days],
  )
  return r.rows as Array<{ id: string; action: string; actor_email: string | null; target_name: string | null; actor_ip: string | null; created_at: string }>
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
    default: return 'The emergency account was used.'
  }
}

export type RecoveryAlert = { to: string; subject: string; text: string; html: string; auditLogId: string }

/**
 * Emails every active owner and admin about each recovery audit row not yet
 * alerted, once per row (aegis_recovery_alerts claims it first, so two
 * callers never both send). `send` queues one email. Called after every
 * recovery sign-in and action, and at startup for anything missed. Returns
 * how many rows it alerted.
 */
export async function sendRecoveryAlerts(db: Db, send: (mail: RecoveryAlert) => Promise<unknown>): Promise<number> {
  const rows = await db.query(
    `INSERT INTO aegis_recovery_alerts (audit_log_id, organization_id)
     SELECT l.id, l.organization_id FROM audit_logs l
      WHERE l.action_category = 'recovery' AND l.organization_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM aegis_recovery_alerts x WHERE x.audit_log_id = l.id)
     ON CONFLICT DO NOTHING
     RETURNING audit_log_id`,
  )
  let n = 0
  for (const { audit_log_id } of rows.rows as Array<{ audit_log_id: string }>) {
    const row = (await db.query(
      `SELECT l.id, l.organization_id, l.action, l.target_name, host(l.actor_ip) AS actor_ip,
              to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI "UTC"') AS at
         FROM audit_logs l WHERE l.id = $1`,
      [audit_log_id],
    )).rows[0] as { id: string; organization_id: string; action: string; target_name: string | null; actor_ip: string | null; at: string }
    const recipients = await db.query<{ email: string }>('SELECT email FROM core_recovery_alert_recipients($1)', [row.organization_id])
    const line = describeRecoveryAction(row.action, row.target_name)
    const where = row.actor_ip ? ` from ${row.actor_ip}` : ''
    const text = `${line}\n\nWhen: ${row.at}${where}.\n\nIf nobody planned this, sign in, check the activity log, and remove or replace the emergency account on Settings > Emergency access.`
    const html = `<p>${escapeHtml(line)}</p><p>When: ${escapeHtml(row.at + where)}.</p><p>If nobody planned this, sign in, check the activity log, and remove or replace the emergency account on Settings &gt; Emergency access.</p>`
    try {
      for (const { email } of recipients.rows) {
        await send({ to: email, subject: 'Aegis: the emergency account was used', text, html, auditLogId: row.id })
      }
    } catch (err) {
      // Not queued: let the next sweep (startup, every five minutes) try again.
      await db.query('DELETE FROM aegis_recovery_alerts WHERE audit_log_id = $1', [row.id])
      throw err
    }
    n++
  }
  return n
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

/** sendRecoveryAlerts through the email queue; never throws (an alert failing must not fail the action). */
export async function alertRecoveryActivity(db: Db): Promise<void> {
  try {
    const { queueEmail } = await import('@/lib/email-queue')
    await sendRecoveryAlerts(db, mail =>
      queueEmail({ to: mail.to, subject: mail.subject, html: mail.html, text: mail.text, type: 'system', priority: 'critical', relatedId: mail.auditLogId }),
    )
  } catch (err) {
    console.error('[recovery] alert failed:', err)
  }
}
