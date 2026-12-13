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
 *   - Afterwards: only a sign-up the signup rules allow, by any method,
 *     Google included. Closed: nobody. Domain-gated: an email at a domain an
 *     administrator opened in Settings > Domains. Open: anyone.
 *     The person's type comes from the email domain: one of the
 *     organization's domains makes a staff person; any other address (only
 *     possible when signup is open) makes a contact with no company, a guest.
 *     After Better Auth inserts the account, user.create.after gives it the
 *     built-in member role (grantSignupMember in lib/role-store.ts). No
 *     signup gives any other role: admin and the rest are only ever granted.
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
    if (firstRun && path !== '/sign-up/email') {
      await client.query('ROLLBACK')
      return { ok: false, message: 'Set up Aegis with the setup token first.' }
    }
    if (!firstRun && !(await isSelfSignupPermitted(email))) {
      await client.query('ROLLBACK')
      return { ok: false, message: 'Self-registration is closed. Ask an administrator for an invite.' }
    }

    let org = await client.query('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
    if (!org.rows[0]) {
      org = await client.query(`INSERT INTO organizations (name) VALUES ('Aegis') RETURNING id`)
    }
    const orgId = org.rows[0].id as string

    // The first account sets Aegis up, so it is staff. Afterwards an address at
    // one of the organization's domains is staff; any other is a contact with
    // no company (a guest), which an administrator can later place.
    let personType: 'staff' | 'contact' = 'staff'
    if (!firstRun) {
      const domain = email.split('@')[1]?.toLowerCase() ?? ''
      const d = await client.query(
        'SELECT 1 FROM organization_domains WHERE organization_id = $1 AND lower(domain) = $2 LIMIT 1',
        [orgId, domain],
      )
      personType = d.rowCount ? 'staff' : 'contact'
    }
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
