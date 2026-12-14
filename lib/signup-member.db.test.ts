/**
 * Self-signup against a real database built the way a fresh install builds it
 * (core SQL, then database/init.sql): who becomes staff, who becomes a guest,
 * and that a signup gets the member role and never more. Runs only when
 * AEGIS_TEST_DATABASE_URL is set: the CI database job sets it; a plain
 * `pnpm test` skips this file.
 *
 * Everything happens in one transaction that is rolled back. prepareNewAccount
 * runs its own transaction, so the pool handed to it turns BEGIN, COMMIT and
 * ROLLBACK into savepoints of the outer one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import type { Pool } from 'pg'
import { completeSignup, prepareNewAccount } from './new-account'
import { grantBootstrapOwner, grantSignupDefaultRole, syncBuiltInRoles } from './role-store'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('self-signup (database)', () => {
  let db: pg.Client
  let orgId: string
  let ownerId: string

  const savepointPool = () =>
    ({
      connect: async () => ({
        query: (sql: string, params?: unknown[]) => {
          if (sql === 'BEGIN') return db.query('SAVEPOINT signup')
          if (sql === 'COMMIT') return db.query('RELEASE SAVEPOINT signup')
          if (sql === 'ROLLBACK') return db.query('ROLLBACK TO SAVEPOINT signup')
          return db.query(sql, params)
        },
        release: () => {},
      }),
    }) as unknown as Pool

  /** What Better Auth does for a sign-up: before hook, insert, after hook. */
  async function signUp(email: string, permitted: boolean, verified = false) {
    const prepared = await prepareNewAccount(savepointPool(), { email, name: 'Pat Example' }, '/sign-up/email', async () => permitted)
    if (!prepared.ok) return { ok: false as const, message: prepared.message }
    const acc = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status, email_verified) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [prepared.fields.organizationId, prepared.fields.personId, email, prepared.fields.status, verified],
    )
    const accountId = acc.rows[0].id as string
    await completeSignup(db, accountId)
    await grantSignupDefaultRole(db, accountId)
    const person = await db.query(`SELECT person_type, company_id FROM people WHERE id = $1`, [prepared.fields.personId])
    return { ok: true as const, accountId, person: person.rows[0], roles: await rolesOf(accountId) }
  }

  async function rolesOf(accountId: string): Promise<string[]> {
    const r = await db.query(
      `SELECT r.name FROM account_roles ar JOIN roles r ON r.id = ar.role_id WHERE ar.account_id = $1 ORDER BY r.name`,
      [accountId],
    )
    return r.rows.map(x => x.name as string)
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url })
    await db.connect()
    await db.query('BEGIN')
    // The oldest organization is the instance's organization.
    const org = await db.query(
      `INSERT INTO organizations (name, created_at, setup_completed_at)
       VALUES ('Signup test', '2000-01-01', now()) RETURNING id`,
    )
    orgId = org.rows[0].id
    await syncBuiltInRoles(db, orgId)
    const person = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', 'Owner', 'owner@signup.test') RETURNING id`,
      [orgId],
    )
    const owner = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, 'owner@signup.test', 'active') RETURNING id`,
      [orgId, person.rows[0].id],
    )
    ownerId = owner.rows[0].id
    await grantBootstrapOwner(db, orgId, ownerId)
    await db.query(
      `INSERT INTO organization_domains (organization_id, domain, allow_self_registration) VALUES ($1, 'signup.test', true)`,
      [orgId],
    )
  })

  afterAll(async () => {
    await db?.query('ROLLBACK').catch(() => {})
    await db?.end()
  })

  it("an address at the organization's domain becomes staff with the member role", async () => {
    const r = await signUp('sam@Signup.test', true)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.person.person_type).toBe('staff')
    expect(r.roles).toEqual(['member'])
  })

  it('any other address (open signup) becomes a contact with no company, with the member role', async () => {
    const r = await signUp('guest@elsewhere.example', true)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.person.person_type).toBe('contact')
    expect(r.person.company_id).toBeNull()
    expect(r.roles).toEqual(['member'])
  })

  it('closed signup is refused and creates nobody', async () => {
    const before = await db.query(`SELECT count(*)::int AS n FROM people WHERE organization_id = $1`, [orgId])
    const r = await signUp('late@elsewhere.example', false)
    expect(r.ok).toBe(false)
    const after = await db.query(`SELECT count(*)::int AS n FROM people WHERE organization_id = $1`, [orgId])
    expect(after.rows[0].n).toBe(before.rows[0].n)
  })

  it('no signup path gives admin or any role but member', async () => {
    const r = await signUp('again@signup.test', true)
    if (!r.ok) throw new Error(r.message)
    await grantSignupDefaultRole(db, r.accountId)
    expect(await rolesOf(r.accountId)).toEqual(['member'])
    // The database refuses any other role without a granter.
    for (const name of ['admin', 'owner', 'technician', 'reader']) {
      await db.query('SAVEPOINT other_role')
      await expect(
        db.query(
          `INSERT INTO account_roles (account_id, role_id)
           SELECT $1, id FROM roles WHERE organization_id = $2 AND name = $3`,
          [r.accountId, orgId, name],
        ),
      ).rejects.toThrow()
      await db.query('ROLLBACK TO SAVEPOINT other_role')
    }
    // Before setup is complete the signup is the person setting Aegis up:
    // setup makes them the owner, so they get no member role.
    await db.query(`UPDATE organizations SET setup_completed_at = NULL WHERE id = $1`, [orgId])
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', 'Setup', 'setup@signup.test') RETURNING id`,
      [orgId],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, 'setup@signup.test', 'active') RETURNING id`,
      [orgId, p.rows[0].id],
    )
    await grantSignupDefaultRole(db, a.rows[0].id)
    expect(await rolesOf(a.rows[0].id)).toEqual([])
    await db.query(`UPDATE organizations SET setup_completed_at = now() WHERE id = $1`, [orgId])
  })

  it('refuses an email that belongs to a person in the directory, and creates nobody', async () => {
    await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', 'Dee', 'dee@signup.test')`,
      [orgId],
    )
    const before = await db.query(`SELECT count(*)::int AS n FROM people WHERE organization_id = $1`, [orgId])
    const r = await signUp('Dee@Signup.test', true)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/Ask IT for an invite/)
    const after = await db.query(`SELECT count(*)::int AS n FROM people WHERE organization_id = $1`, [orgId])
    expect(after.rows[0].n).toBe(before.rows[0].n)
    const linked = await db.query(
      `SELECT count(*)::int AS n FROM accounts a JOIN people p ON p.id = a.person_id WHERE lower(p.email) = 'dee@signup.test'`,
    )
    expect(linked.rows[0].n).toBe(0)
  })

  it('a sign-up whose account was never created does not block the email', async () => {
    // Better Auth ran the before hook, then failed to insert the account.
    const first = await prepareNewAccount(savepointPool(), { email: 'retry@signup.test', name: 'Re Try' }, '/sign-up/email', async () => true)
    expect(first.ok).toBe(true)
    const again = await signUp('retry@signup.test', true)
    expect(again.ok).toBe(true)
    if (!again.ok || !first.ok) return
    const people = await db.query(`SELECT count(*)::int AS n FROM people WHERE lower(email) = 'retry@signup.test'`)
    expect(people.rows[0].n).toBe(1)
    const pending = await db.query(`SELECT signup_pending FROM aegis_person_details WHERE person_id = $1`, [first.fields.personId])
    expect(pending.rows[0].signup_pending).toBe(false)
    expect(again.roles).toEqual(['member'])
    // Once the account exists, another sign-up with the email is refused.
    const third = await prepareNewAccount(savepointPool(), { email: 'retry@signup.test' }, '/sign-up/email', async () => true)
    expect(third.ok).toBe(false)
  })

  it('refuses a sign-up before setup is complete, so no account is left without a role', async () => {
    await db.query(`UPDATE organizations SET setup_completed_at = NULL WHERE id = $1`, [orgId])
    const r = await prepareNewAccount(savepointPool(), { email: 'early@signup.test' }, '/sign-up/email', async () => true)
    await db.query(`UPDATE organizations SET setup_completed_at = now() WHERE id = $1`, [orgId])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toMatch(/still being set up/)
  })

  describe("the email domain's sign-in rule (core sign_in_domains)", () => {
    const role = async (name: string) =>
      (await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2 AND is_built_in`, [orgId, name])).rows[0].id as string
    const rule = async (domain: string, audience: 'internal' | 'external', def: string, max: string | null) =>
      db.query(
        `INSERT INTO sign_in_domains (organization_id, domain, audience, default_role_id, maximum_role_id, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [orgId, domain, audience, await role(def), max ? await role(max) : null, ownerId],
      )

    it('an internal domain makes staff; a verified email gets its default role, an unverified one member', async () => {
      await rule('rules.test', 'internal', 'reader', null)
      const verified = await signUp('vera@rules.test', true, true)
      if (!verified.ok) throw new Error(verified.message)
      expect(verified.person.person_type).toBe('staff')
      expect(verified.roles).toEqual(['reader'])
      const unverified = await signUp('una@rules.test', true, false)
      if (!unverified.ok) throw new Error(unverified.message)
      expect(unverified.person.person_type).toBe('staff')
      expect(unverified.roles).toEqual(['member'])
    })

    it('an external rule makes a guest (a contact with no company), even for one of the organization domains', async () => {
      await db.query(
        `INSERT INTO organization_domains (organization_id, domain, allow_self_registration) VALUES ($1, 'branch.test', true)`,
        [orgId],
      )
      await rule('branch.test', 'external', 'member', 'member')
      const r = await signUp('outside@branch.test', true, true)
      if (!r.ok) throw new Error(r.message)
      expect(r.person.person_type).toBe('contact')
      expect(r.person.company_id).toBeNull()
      expect(r.roles).toEqual(['member'])
    })

    it('a subdomain follows its parent domain rule', async () => {
      const r = await signUp('sub@eu.rules.test', true, true)
      if (!r.ok) throw new Error(r.message)
      expect(r.person.person_type).toBe('staff')
      expect(r.roles).toEqual(['reader'])
    })

    it('admin and owner are never a domain default', async () => {
      for (const name of ['admin', 'owner']) {
        await db.query('SAVEPOINT default_admin')
        await expect(rule(`${name}.rules.test`, 'internal', name, null)).rejects.toThrow(/never a domain default/)
        await db.query('ROLLBACK TO SAVEPOINT default_admin')
      }
    })
  })
})
