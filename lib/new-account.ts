/**
 * Better Auth creates accounts (its user model is the core `accounts` table).
 * Every account belongs to a person of the organization, so before Better
 * Auth inserts one, this makes the person and fills in organization_id,
 * person_id and status.
 *
 *   - First run (no account yet): only the email sign-up, which hooks.before
 *     has already checked for the one-time setup token. The organization is
 *     created here with a placeholder name; /api/setup/complete names it and
 *     makes this account the owner.
 *   - Afterwards: only a sign-up the signup rules allow (an email domain an
 *     administrator opened in Settings > Domains), by any method, Google
 *     included. The person's type is the domain's auto_person_type; such an
 *     account starts with no role, which an administrator grants.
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
  const email = (user.email ?? '').trim()
  if (!email) return { ok: false, message: 'An email address is required.' }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // One first-run claim at a time.
    await client.query("SELECT pg_advisory_xact_lock(hashtext('aegis.first_account'))")
    const anyAccount = await client.query('SELECT 1 FROM accounts LIMIT 1')
    const firstRun = anyAccount.rowCount === 0
    let personType = 'staff'
    if (firstRun) {
      if (path !== '/sign-up/email') {
        await client.query('ROLLBACK')
        return { ok: false, message: 'Set up Aegis with the setup token first.' }
      }
    } else {
      if (!(await isSelfSignupPermitted(email))) {
        await client.query('ROLLBACK')
        return { ok: false, message: 'Self-registration is closed. Ask an administrator for an invite.' }
      }
      const domain = email.split('@')[1]?.toLowerCase() ?? ''
      const d = await client.query(
        `SELECT auto_person_type FROM organization_domains
          WHERE lower(domain) = $1 AND allow_self_registration = true LIMIT 1`,
        [domain],
      )
      // A contact who signs up has no company yet; an administrator sets it.
      personType = d.rows[0]?.auto_person_type === 'contact' ? 'contact' : 'staff'
    }

    let org = await client.query('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
    if (!org.rows[0]) {
      org = await client.query(`INSERT INTO organizations (name) VALUES ('Aegis') RETURNING id`)
    }
    const orgId = org.rows[0].id as string
    const { first, last } = splitName(user.name)
    const person = await client.query(
      `INSERT INTO people (organization_id, person_type, first_name, last_name, email, photo_url)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [orgId, personType, first, last, email, user.image ?? null],
    )
    await client.query('COMMIT')
    return { ok: true, fields: { organizationId: orgId, personId: person.rows[0].id, status: 'active' } }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
