/**
 * Roles on the core tables, against a real database built the way a fresh
 * install builds it (core SQL, then database/init.sql). Runs only when
 * AEGIS_TEST_DATABASE_URL is set: the CI database job sets it; a plain
 * `pnpm test` skips this file.
 *
 * Everything happens in one transaction that is rolled back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { STARTING_ROLES, parseRolePermissions } from './roles'
import { grantBootstrapOwner, loadRolePermissions, setAccountRoles, syncBuiltInRoles } from './role-store'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('role store (database)', () => {
  let db: pg.Client
  let orgId: string

  async function account(email: string): Promise<string> {
    const person = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email)
       VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [orgId, email.split('@')[0], email],
    )
    const acc = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status)
       VALUES ($1, $2, $3, 'active') RETURNING id`,
      [orgId, person.rows[0].id, email],
    )
    return acc.rows[0].id
  }

  async function roleId(name: string): Promise<string> {
    const r = await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [orgId, name])
    return r.rows[0].id
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url })
    await db.connect()
    await db.query('BEGIN')
    const org = await db.query(`INSERT INTO organizations (name) VALUES ('Role store test') RETURNING id`)
    orgId = org.rows[0].id
  })

  afterAll(async () => {
    await db?.query('ROLLBACK').catch(() => {})
    await db?.end()
  })

  it('gives the built-in roles the permissions in lib/roles.ts, and a second sync changes nothing', async () => {
    const first = await syncBuiltInRoles(db, orgId)
    expect(first.length).toBeGreaterThan(0)
    for (const def of STARTING_ROLES.filter(r => r.is_built_in)) {
      const stored = await loadRolePermissions(db, await roleId(def.name))
      expect([...stored.permissions].sort()).toEqual([...def.permissions].sort())
      expect(stored.ticket_access).toBe(def.ticket_access)
      // Stored on core's roles.ticket_access (0.5.0), set explicitly for every starting role.
      const col = await db.query(`SELECT ticket_access FROM roles WHERE id = $1`, [await roleId(def.name)])
      expect(col.rows[0].ticket_access).toBe(def.ticket_access)
    }
    // The Aegis side table is gone: core holds the setting.
    const side = await db.query(`SELECT to_regclass('public.aegis_role_settings') AS t`)
    expect(side.rows[0].t).toBeNull()
    // Fails if the sync rewrites rows that already match (startup would then
    // churn role_permissions on every boot).
    expect(await syncBuiltInRoles(db, orgId)).toEqual([])
  })

  it('puts the setup owner in through the one bootstrap grant, and roles are granted by an admin only', async () => {
    const owner = await account('owner@example.test')
    const tech = await account('tech@example.test')
    const other = await account('other@example.test')
    await grantBootstrapOwner(db, orgId, owner)

    await setAccountRoles(db, tech, [await roleId('technician')], owner)
    const held = await db.query(`SELECT role_id FROM account_roles WHERE account_id = $1`, [tech])
    expect(held.rows.map(r => r.role_id)).toEqual([await roleId('technician')])

    // A technician cannot grant (core's trigger). Fails if grants stop being
    // checked in the database.
    await db.query('SAVEPOINT refuse')
    await expect(setAccountRoles(db, other, [await roleId('member')], tech)).rejects.toThrow()
    await db.query('ROLLBACK TO SAVEPOINT refuse')

    const perms = await db.query(`SELECT aegis_account_permissions($1) AS p`, [tech])
    expect(parseRolePermissions({ permissions: perms.rows[0].p, ticket_access: 'own' }).permissions)
      .toEqual(expect.arrayContaining(STARTING_ROLES.find(r => r.name === 'technician')!.permissions))
  })
})
