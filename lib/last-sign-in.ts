/**
 * Last sign-in: Settings > Users shows `accounts.last_sign_in_at`.
 *
 * Every sign-in that completes creates a Better Auth session, whatever the
 * method (password, password + two-factor code, passkey, Google, email code),
 * so lib/auth.ts calls recordSignIn() from its session-create database hook.
 * The session's user id is the account id.
 */
export const RECORD_SIGN_IN_SQL = `
  UPDATE accounts SET last_sign_in_at = now() WHERE id::text = $1
`

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<unknown> }

export async function recordSignIn(
  db: Queryable,
  session: { userId?: string | null },
): Promise<void> {
  if (!session.userId) return
  try {
    await db.query(RECORD_SIGN_IN_SQL, [session.userId])
  } catch (err) {
    console.error('[auth] could not record last sign-in:', err)
  }
}
