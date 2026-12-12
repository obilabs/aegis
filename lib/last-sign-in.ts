/**
 * Last sign-in: Settings > Users shows `users.last_login_at`.
 *
 * Every sign-in that completes creates a Better Auth session, whatever the
 * method (password, password + two-factor code, passkey, Google, email code),
 * so lib/auth.ts calls recordSignIn() from its session-create database hook.
 * A session an administrator opens as someone else (impersonation) is not
 * that person signing in, so it is skipped.
 *
 * Better Auth's "user" row and the portal's users row are the same person
 * matched by email (setup and invites create both with the same address).
 */
export const RECORD_SIGN_IN_SQL = `
  UPDATE users u
     SET last_login_at = now()
    FROM "user" au
   WHERE au.id = $1
     AND lower(u.email) = lower(au.email)
`

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<unknown> }

export async function recordSignIn(
  db: Queryable,
  session: { userId?: string | null; impersonatedBy?: string | null },
): Promise<void> {
  if (!session.userId || session.impersonatedBy) return
  try {
    await db.query(RECORD_SIGN_IN_SQL, [session.userId])
  } catch (err) {
    // Never block a sign-in because this column could not be written.
    console.error('[auth] could not record last sign-in:', err)
  }
}
