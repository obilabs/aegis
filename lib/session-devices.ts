/**
 * Sessions as devices (core 0.7.0): each Better Auth session row is one
 * device a person is signed in on. Read and end them only here, through
 * core's functions, so an ended session is kept as history with who ended it
 * and why (`core_end_session`, `core_end_account_sessions`), and nothing ever
 * deletes a row by hand.
 *
 * The lists show live sessions only: not ended, not waiting for a second
 * factor, not expired. Replies are core's `session` shape (no token, no
 * address).
 */
import type { Pool, PoolClient } from 'pg'

type Db = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>

/** core `session` columns, with `is_current` for the session making the request ($2). */
const SESSION_SELECT = `
  SELECT s.id, s.account_id, a.person_id,
         COALESCE(person_display_name(p), a.name, a.email, '') AS person_name,
         s.product, s.client_kind, s.sign_in_method, s.device_label, s.user_agent, s.location,
         s.created_at, s.last_active_at, s.expires_at, s.ended_at, s.ended_by, s.ended_reason,
         (s.id = $2) AS is_current
    FROM auth_sessions s
    JOIN accounts a ON a.id = s.account_id
    JOIN people p ON p.id = a.person_id`

const LIVE = `s.ended_at IS NULL AND NOT s.pending_second_factor AND s.expires_at > now()`

export type SessionRow = {
  id: string
  account_id: string
  person_id: string
  person_name: string
  product: string
  client_kind: string
  sign_in_method: string
  device_label: string | null
  user_agent: string | null
  location: string | null
  created_at: string
  last_active_at: string
  expires_at: string
  ended_at: string | null
  ended_by: string | null
  ended_reason: string | null
  is_current: boolean
}

/** The live sessions of an account, most recently active first. */
export async function listLiveSessions(
  db: Db, accountId: string, orgId: string, currentSessionId: string | null,
): Promise<SessionRow[]> {
  const r = await db.query<SessionRow>(
    `${SESSION_SELECT}
      WHERE s.account_id = $1 AND a.organization_id = $3 AND ${LIVE}
        AND s.product IS NOT NULL AND s.client_kind IS NOT NULL AND s.sign_in_method IS NOT NULL
      ORDER BY s.last_active_at DESC, s.created_at DESC`,
    [accountId, currentSessionId ?? '', orgId],
  )
  return r.rows
}

/**
 * Ends one of the account's own live sessions (signing a device out).
 * False when there is no such live session of that account.
 */
export async function endOwnSession(db: Db, accountId: string, sessionId: string): Promise<boolean> {
  const own = await db.query(
    `SELECT 1 FROM auth_sessions s WHERE s.id = $1 AND s.account_id = $2 AND ${LIVE}`,
    [sessionId, accountId],
  )
  if (!own.rows.length) return false
  const r = await db.query<{ ended: boolean }>(
    `SELECT core_end_session($1, $2::uuid, 'revoked') AS ended`,
    [sessionId, accountId],
  )
  return r.rows[0]?.ended === true
}

/**
 * Ends every live session of an account but `keepSessionId` (null: all).
 * `endedBy` is the person doing it; core refuses an actor who may not act on
 * the account (core_may_act_on_account). Returns how many ended.
 */
export async function endAccountSessions(
  db: Db, accountId: string, endedBy: string, keepSessionId: string | null,
): Promise<number> {
  const r = await db.query<{ ended: number }>(
    `SELECT core_end_account_sessions($1::uuid, $2::uuid, 'revoked', $3) AS ended`,
    [accountId, endedBy, keepSessionId],
  )
  return r.rows[0]?.ended ?? 0
}

/** Whether a database error is core refusing the actor (insufficient_privilege). */
export function isActorRefused(err: unknown): boolean {
  return (err as { code?: string } | null)?.code === '42501'
}
