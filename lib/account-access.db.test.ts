/**
 * Taking access away, against a real database built the way a fresh install
 * builds it (core SQL, then database/init.sql). Runs only when
 * AEGIS_TEST_DATABASE_URL is set (the CI database job); everything happens in
 * one transaction that is rolled back.
 *
 *   - Deleting a person suspends their account in the same transaction: no
 *     session survives, a personal key of the account is refused, and the
 *     suspension is audited (lib/person-delete.ts).
 *   - An owner's person is deleted only by an owner, an administrator's only
 *     by an owner or admin; nobody deletes their own.
 *   - Only an owner takes the owner role off an account (lib/role-store.ts).
 *   - Core refuses an admin:full key from an account that is not a built-in
 *     owner or admin (the routes check first: lib/api-key-scopes.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { grantBootstrapOwner, setAccountRoles, syncBuiltInRoles } from './role-store'
import { softDeletePerson } from './person-delete'
import { adminFullKeyRefusal } from './api-key-scopes'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('taking access away (database)', () => {
  let db: pg.Client
  let orgId: string
  const ids: Record<string, { person: string; account: string }> = {}

  async function account(name: string): Promise<{ person: string; account: string }> {
    const email = `${name}@access.test`
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [orgId, name, email],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [orgId, p.rows[0].id, email],
    )
    ids[name] = { person: p.rows[0].id, account: a.rows[0].id }
    return ids[name]
  }

  async function roleId(name: string): Promise<string> {
    const r = await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [orgId, name])
    return r.rows[0].id
  }

  async function rolesOf(accountId: string): Promise<string[]> {
    const r = await db.query(
      `SELECT r.name FROM account_roles ar JOIN roles r ON r.id = ar.role_id WHERE ar.account_id = $1 ORDER BY r.name`,
      [accountId],
    )
    return r.rows.map(x => x.name as string)
  }

  /** Run `fn` in a savepoint that is always rolled back. */
  async function attempt<T>(fn: () => Promise<T>): Promise<T> {
    await db.query('SAVEPOINT attempt')
    try {
      return await fn()
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT attempt')
    }
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url })
    await db.connect()
    await db.query('BEGIN')
    const org = await db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('Access test', now()) RETURNING id`)
    orgId = org.rows[0].id
    await syncBuiltInRoles(db, orgId)
    const olive = await account('olive')
    await grantBootstrapOwner(db, orgId, olive.account)
    const owen = await account('owen')
    await setAccountRoles(db, owen.account, [await roleId('owner')], olive.account)
    const adam = await account('adam')
    await setAccountRoles(db, adam.account, [await roleId('admin')], olive.account)
    const tess = await account('tess')
    await setAccountRoles(db, tess.account, [await roleId('technician')], olive.account)
    const carl = await account('carl')
    await setAccountRoles(db, carl.account, [await roleId('member')], olive.account)
    await db.query(
      `INSERT INTO auth_sessions (account_id, token, expires_at, product, client_kind, sign_in_method)
       VALUES ($1, 'access-test-carl', now() + interval '1 day', 'aegis', 'web', 'credential')`,
      [carl.account],
    )
  })

  afterAll(async () => {
    await db?.query('ROLLBACK').catch(() => {})
    await db?.end()
  })

  it('deleting a person suspends their account, ends its sessions and audits it', async () => {
    const carl = ids.carl
    const r = await attempt(async () => {
      const result = await softDeletePerson(db, {
        personId: carl.person, orgId, actorId: ids.tess.account, reason: 'left',
      })
      const acc = await db.query(`SELECT status, suspended_by, suspended_reason FROM accounts WHERE id = $1`, [carl.account])
      // Ended, not deleted: core keeps the device as history.
      const sessions = await db.query(
        `SELECT count(*)::int AS n FROM auth_sessions WHERE account_id = $1 AND ended_at IS NULL`, [carl.account])
      const audit = await db.query(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'account.suspend' AND target_id = $1::text`,
        [carl.account],
      )
      const person = await db.query(`SELECT deleted_at IS NOT NULL AS deleted FROM people WHERE id = $1`, [carl.person])
      return { result, acc: acc.rows[0], sessions: sessions.rows[0].n, audit: audit.rows[0].n, deleted: person.rows[0].deleted }
    })
    expect(r.result.kind).toBe('deleted')
    expect(r.deleted).toBe(true)
    expect(r.acc.status).toBe('suspended')
    expect(r.acc.suspended_by).toBe(ids.tess.account)
    expect(r.sessions).toBe(0)
    expect(r.audit).toBe(1)
  })

  it("an owner's person is deleted only by an owner", async () => {
    const byAdmin = await attempt(() =>
      softDeletePerson(db, { personId: ids.owen.person, orgId, actorId: ids.adam.account, reason: null }),
    )
    expect(byAdmin).toMatchObject({ kind: 'refused', status: 403 })
    const byOwner = await attempt(() =>
      softDeletePerson(db, { personId: ids.owen.person, orgId, actorId: ids.olive.account, reason: null }),
    )
    expect(byOwner.kind).toBe('deleted')
  })

  it("an administrator's person is not deleted by a technician", async () => {
    const r = await attempt(() =>
      softDeletePerson(db, { personId: ids.adam.person, orgId, actorId: ids.tess.account, reason: null }),
    )
    expect(r).toMatchObject({ kind: 'refused', status: 403 })
  })

  it('nobody deletes their own person', async () => {
    const r = await attempt(() =>
      softDeletePerson(db, { personId: ids.adam.person, orgId, actorId: ids.adam.account, reason: null }),
    )
    expect(r).toMatchObject({ kind: 'refused', status: 403 })
  })

  it('only an owner takes the owner role off an account', async () => {
    const tech = await roleId('technician')
    await attempt(async () => {
      await expect(setAccountRoles(db, ids.owen.account, [tech], ids.adam.account)).rejects.toMatchObject({ code: '42501' })
    })
    expect(await rolesOf(ids.owen.account)).toEqual(['owner'])
    const after = await attempt(async () => {
      await setAccountRoles(db, ids.owen.account, [tech], ids.olive.account)
      return rolesOf(ids.owen.account)
    })
    expect(after).toEqual(['technician'])
  })

  it('an admin:full key from a custom administrator role is refused before the database refuses it', async () => {
    // A custom role holding admin:full is an administrator in Aegis, but core
    // lets only a built-in owner or admin create an admin:full key.
    const custom = await db.query(
      `INSERT INTO roles (organization_id, name, description, is_built_in, created_by)
       VALUES ($1, 'Custom admin', 'test', false, $2) RETURNING id`,
      [orgId, ids.olive.account],
    )
    await db.query(`INSERT INTO role_permissions (role_id, permission) VALUES ($1, 'admin:full')`, [custom.rows[0].id])
    const cara = await account('cara')
    await setAccountRoles(db, cara.account, [custom.rows[0].id], ids.olive.account)

    // The check the routes run first.
    expect(await adminFullKeyRefusal(db, cara.account, ['admin:full'])).toMatch(/owner or admin/)
    expect(await adminFullKeyRefusal(db, cara.account, ['tickets:read'])).toBeNull()
    expect(await adminFullKeyRefusal(db, ids.adam.account, ['admin:full'])).toBeNull()

    // What the database does without it.
    await attempt(async () => {
      await expect(
        db.query(
          `INSERT INTO api_keys (organization_id, name, key_hash, key_prefix, scopes, key_type, account_id, created_by)
           VALUES ($1, 'k', 'hash-access-test', 'aegis_x', ARRAY['admin:full'], 'personal', $2, $2)`,
          [orgId, cara.account],
        ),
      ).rejects.toMatchObject({ code: '42501' })
    })
  })
})
