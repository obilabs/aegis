/**
 * Whether an account may start a new session.
 *
 * Better Auth's user model is the core `accounts` table, so the session's
 * user id is the account id. Only an `active` account signs in: an
 * administrator suspends an account (Settings > Users), a cascade revoke of an
 * MSP pairing suspends the accounts that firm provisioned, a locked account
 * waits out its lock, an invited one sets a password first, and a deleted one
 * never comes back. An account that is not there is refused too.
 */

type Queryable = {
  query: <T>(sql: string, params: unknown[]) => Promise<{ rows: T[] }>
}

export async function isSessionBlocked(db: Queryable, accountId: string): Promise<boolean> {
  const { rows } = await db.query<{ status: string }>(
    `SELECT status FROM accounts WHERE id::text = $1`,
    [accountId],
  )
  return rows[0]?.status !== 'active'
}
