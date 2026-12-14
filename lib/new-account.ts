/**
 * Better Auth creates accounts (its user model is the core `accounts` table).
 * Every account belongs to a person of the organization, so before Better
 * Auth inserts one, this makes the person and fills in organization_id,
 * person_id and status.
 *
 *   - First run (no account yet): only the email sign-up, which hooks.before
 *     has already checked for the one-time setup token. The organization is
 *     created here with a placeholder name; /api/v1/setup/complete names it and
 *     makes this account the owner.
 *   - Afterwards: only a sign-up the signup rules allow, by any method,
 *     Google included. Closed: nobody. Domain-gated: an email at a domain an
 *     administrator opened in Settings > Domains. Open: anyone.
 *     The person's type comes from the email domain's sign-in rule (core
 *     sign_in_domains): internal makes a staff person, external a contact
 *     with no company, a guest. Without a rule of its own, one of the
 *     organization's domains (Settings > Domains) is internal and any other
 *     address (only possible when signup is open) external.
 *     After Better Auth inserts the account, user.create.after gives it the
 *     domain's default role, member without a rule (grantSignupDefaultRole in
 *     lib/role-store.ts). Admin and owner are never a default (core): they
 *     are only ever granted.
 *
 *   - Before setup is complete only the first account may exist (it becomes
 *     the owner); any other sign-up waits for setup, so no account is left
 *     without a role.
 *   - An email that already belongs to a person in the directory is refused
 *     ("ask IT for an invite"): a sign-up never takes over a person it has not
 *     proven to be. The one exception is a person left by an earlier sign-up
 *     of the same email whose account was never created
 *     (aegis_person_details.signup_pending): that person is reused, so a
 *     failed sign-up never blocks the email. completeSignup() clears the mark
 *     once the account exists.
 *
 * People an administrator invites are created by the users route, not here.
 */
import type { Pool } from 'pg'

type NewUser = { email: string; name?: string | null; image?: string | null }
type Result =
  | { ok: true; fields: { organizationId: string; personId: string; status: 'active' } }
  | { ok: false; message: string }

/** "Ada Lovelace" -> first "Ada", last "Lovelace". */
export function splitName(name: string | null | undefined): { first: string | null; last: string | null } {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return { first: null, last: null }
  if (parts.length === 1) return { first: parts[0], last: null }
  return { first: parts.slice(0, -1).join(' '), last: parts[parts.length - 1] }
}

export async function prepareNewAccount(
  pool: Pool,
  user: NewUser,
  path: string | null,
  isSelfSignupPermitted: (email: string) => Promise<boolean>,
): Promise<Result> {
  const email = (user.email ?? '').trim().toLowerCase()
  if (!email) return { ok: false, message: 'An email address is required.' }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // One first-run claim at a time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('aegis.first_account'))")
    const anyAccount = await client.query('SELECT 1 FROM accounts LIMIT 1')
    const firstRun = anyAccount.rowCount === 0
    if (firstRun && path !== '/sign-up/email') {
      await client.query('ROLLBACK')
      return { ok: false, message: 'Set up Aegis with the setup token first.' }
    }
    if (!firstRun && !(await isSelfSignupPermitted(email))) {
      await client.query('ROLLBACK')
      return { ok: false, message: 'Self-registration is closed. Ask an administrator for an invite.' }
    }

    let org = await client.query('SELECT id, setup_completed_at FROM organizations ORDER BY created_at ASC LIMIT 1')
    if (!org.rows[0]) {
      org = await client.query(`INSERT INTO organizations (name) VALUES ('Aegis') RETURNING id, setup_completed_at`)
    }
    const orgId = org.rows[0].id as string
    if (!firstRun && !org.rows[0].setup_completed_at) {
      await client.query('ROLLBACK')
      return { ok: false, message: 'Aegis is still being set up. Try again once setup is finished.' }
    }

    // One sign-up per email at a time.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('aegis.signup:' || $1))`, [email])
    const existing = await client.query(
      `SELECT p.id,
              EXISTS (SELECT 1 FROM accounts a WHERE a.person_id = p.id AND a.status <> 'deleted') AS has_account,
              COALESCE(d.signup_pending, false) AS signup_pending
         FROM people p LEFT JOIN aegis_person_details d ON d.person_id = p.id
        WHERE p.organization_id = $1 AND lower(p.email) = $2 AND p.deleted_at IS NULL`,
      [orgId, email],
    )
    const found = existing.rows[0] as { id: string; has_account: boolean; signup_pending: boolean } | undefined
    if (found && (found.has_account || !found.signup_pending)) {
      await client.query('ROLLBACK')
      return {
        ok: false,
        message: found.has_account
          ? 'An account with this email already exists. Sign in instead.'
          : 'This email already belongs to someone in the directory. Ask IT for an invite.',
      }
    }

    // The first account sets Aegis up, so it is staff. Afterwards the email
    // domain's sign-in rule decides (core sign_in_domains): an internal
    // domain is staff, an external one a contact with no company (a guest,
    // which an administrator can later place). Without a rule of its own,
    // the organization's domains (Settings > Domains) are internal and any
    // other address is a guest.
    let personType: 'staff' | 'contact' = 'staff'
    if (!firstRun) {
      const d = await client.query<{ audience: string | null; own: boolean }>(
        `SELECT (SELECT CASE WHEN r.domain = '*' THEN NULL ELSE r.audience END
                   FROM core_sign_in_domain_for($1::uuid, $2) r) AS audience,
                EXISTS (SELECT 1 FROM organization_domains
                         WHERE organization_id = $1 AND lower(domain) = core_email_domain($2)) AS own`,
        [orgId, email],
      )
      const row = d.rows[0]
      personType = (row?.audience ?? (row?.own ? 'internal' : 'external')) === 'internal' ? 'staff' : 'contact'
    }
    const { first, last } = splitName(user.name)
    let personId: string
    if (found) {
      // Left by an earlier sign-up of this email that never got its account.
      await client.query(
        `UPDATE people SET person_type = $2, first_name = $3, last_name = $4, photo_url = $5,
                company_id = NULL
          WHERE id = $1`,
        [found.id, personType, first, last, user.image ?? null],
      )
      personId = found.id
    } else {
      const person = await client.query(
        `INSERT INTO people (organization_id, person_type, first_name, last_name, email, photo_url)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [orgId, personType, first, last, email, user.image ?? null],
      )
      personId = person.rows[0].id
      await client.query(
        `INSERT INTO aegis_person_details (person_id, signup_pending) VALUES ($1, true)`,
        [personId],
      )
    }
    await client.query('COMMIT')
    return { ok: true, fields: { organizationId: orgId, personId, status: 'active' } }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** The account of a sign-up now exists: its person is no longer pending. */
export async function completeSignup(
  db: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  accountId: string,
): Promise<void> {
  await db.query(
    `UPDATE aegis_person_details d SET signup_pending = false, updated_at = now()
       FROM accounts a
      WHERE a.id = $1 AND d.person_id = a.person_id AND d.signup_pending`,
    [accountId],
  )
}
