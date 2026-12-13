/**
 * Completing setup can be retried after a failure part-way (core SQL, then
 * database/init.sql; runs only when AEGIS_TEST_DATABASE_URL is set; one
 * transaction, rolled back).
 *
 * Fails if the first step closes setup (a failed seed would then leave a
 * half-set-up install that answers 409 to every retry), or if running the
 * first step again breaks on the owner grant.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { claimSetup, finishSetup } from './setup-complete'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('setup completion (database)', () => {
  let db: pg.Client
  let orgId: string
  let accountId: string

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url })
    await db.connect()
    await db.query('BEGIN')
    const org = await db.query(`INSERT INTO organizations (name) VALUES ('Aegis') RETURNING id`)
    orgId = org.rows[0].id
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', 'First', 'first@setup.test') RETURNING id`,
      [orgId],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, 'first@setup.test', 'active') RETURNING id`,
      [orgId, p.rows[0].id],
    )
    accountId = a.rows[0].id
  })

  afterAll(async () => {
    await db?.query('ROLLBACK').catch(() => {})
    await db?.end()
  })

  const claim = () =>
    claimSetup(db, { orgId, accountId, orgName: 'Example Co', instanceId: 'inst-1', tier: 0, settings: { industry: 'other' } })

  it('leaves setup open after the first step, and the first step can run again', async () => {
    expect(await claim()).toBe('claimed')
    const open = await db.query(`SELECT setup_completed_at, name FROM organizations WHERE id = $1`, [orgId])
    expect(open.rows[0].setup_completed_at).toBeNull()
    expect(open.rows[0].name).toBe('Example Co')

    // A retry after a failed seed: no error, one owner grant.
    expect(await claim()).toBe('claimed')
    const owners = await db.query(
      `SELECT count(*)::int AS n FROM account_roles ar JOIN roles r ON r.id = ar.role_id
        WHERE ar.account_id = $1 AND r.name = 'owner'`,
      [accountId],
    )
    expect(owners.rows[0].n).toBe(1)

    // The built-in All staff group exists once, and its one member so far is
    // the staff person running setup.
    const groups = await db.query(
      `SELECT g.id, g.name, g.is_system FROM groups g
        WHERE g.organization_id = $1 AND g.builtin_key = 'all_staff'
          AND EXISTS (SELECT 1 FROM aegis_builtin_group_guards x WHERE x.group_id = g.id)`,
      [orgId],
    )
    expect(groups.rows).toHaveLength(1)
    expect(groups.rows[0]).toMatchObject({ name: 'All staff', is_system: true })
    const members = await db.query(`SELECT aegis_group_person_ids($1) AS id`, [groups.rows[0].id])
    expect(members.rows).toHaveLength(1)
  })

  it('closes setup once, at the end', async () => {
    expect(await finishSetup(db, orgId)).toBe(true)
    expect(await finishSetup(db, orgId)).toBe(false)
    expect(await claim()).toBe('already_complete')
  })
})
