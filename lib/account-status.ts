/**
 * Whether an auth user may start a new session.
 *
 * Better Auth signs people in against its own "user" table. Whether the
 * person is still allowed in lives on the app's `users` row (matched by
 * email): an administrator can set it inactive or suspended, and a cascade
 * revoke of an MSP pairing sets the people that firm provisioned to
 * `disabled`. A session must not be created for any of those.
 *
 * Fails open only when there is no app `users` row at all (first-run, before
 * the row exists), so bootstrap is not locked out.
 */

export const BLOCKED_STATUSES = ['disabled', 'inactive', 'suspended'] as const

type Queryable = {
  query: <T>(sql: string, params: unknown[]) => Promise<{ rows: T[] }>
}

export async function isSessionBlocked(db: Queryable, authUserId: string): Promise<boolean> {
  const { rows } = await db.query<{ status: string | null; disabled_at: Date | null }>(
    `SELECT u.status, u.disabled_at
       FROM "user" au
       JOIN users u ON lower(u.email) = lower(au.email)
      WHERE au.id = $1`,
    [authUserId],
  )
  if (rows.length === 0) return false
  // Allowed if any matching app account is still in good standing.
  return rows.every(
    (r) =>
      r.disabled_at !== null ||
      (r.status !== null && (BLOCKED_STATUSES as readonly string[]).includes(r.status)),
  )
}
