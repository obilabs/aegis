/**
 * A legal hold set while an erasure runs wins. Two connections against a real
 * database (core SQL, then database/init.sql); runs only when
 * AEGIS_TEST_DATABASE_URL is set.
 *
 * Connection A puts Hank on legal hold and holds its transaction open;
 * connection B starts erasing Hank. aegis_erase_person locks the person row
 * before it reads the hold, so B waits for A, then sees the hold and refuses.
 * Fails if the erasure reads the hold before locking the person (B would read
 * "no hold", go on, and erase Hank once A commits).
 *
 * The rows are committed (two connections cannot share a rolled-back
 * transaction) in their own organization; CI runs this file after the other
 * database tests, on a throwaway database.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import pg from 'pg'
import { grantBootstrapOwner, setAccountRoles, syncBuiltInRoles } from './role-store'
import { erasePerson, setLegalHold } from './person-erasure'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('legal hold against a running erasure (database)', () => {
  let a: pg.Client
  let b: pg.Client
  let orgId: string
  let hank: string
  let adam: string

  beforeAll(async () => {
    a = new pg.Client({ connectionString: url })
    b = new pg.Client({ connectionString: url })
    await a.connect()
    await b.connect()
    const tag = Math.random().toString(36).slice(2, 8)
    const org = await a.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ($1, now()) RETURNING id`, [`Legal hold race ${tag}`])
    orgId = org.rows[0].id
    await syncBuiltInRoles(a, orgId)
    const person = async (name: string) =>
      (await a.query(`INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
        [orgId, name, `${name}-${tag}@race.test`])).rows[0].id as string
    const acct = async (p: string, name: string) =>
      (await a.query(`INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
        [orgId, p, `${name}-${tag}@race.test`])).rows[0].id as string
    const olive = await acct(await person('olive'), 'olive')
    await grantBootstrapOwner(a, orgId, olive)
    adam = await acct(await person('adam'), 'adam')
    const adminRole = (await a.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = 'admin'`, [orgId])).rows[0].id
    await setAccountRoles(a, adam, [adminRole], olive)
    hank = await person('hank')
    await a.query(`UPDATE people SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [hank, adam])
  })

  afterAll(async () => {
    await a?.end()
    await b?.end()
  })

  it('the erasure waits for the hold and is refused', async () => {
    await a.query('BEGIN')
    await setLegalHold(a, hank, orgId, true)

    await b.query('BEGIN')
    const erasing = erasePerson(b, hank, adam).then(
      () => 'erased',
      (err: { constraint?: string }) => err.constraint ?? String(err),
    )
    // Give B time to reach the lock (or, without it, run past the check).
    await new Promise(r => setTimeout(r, 750))
    await a.query('COMMIT')

    const outcome = await erasing
    await b.query('ROLLBACK')
    expect(outcome).toBe('aegis_person_legal_hold')
    const p = await a.query(`SELECT erased_at FROM people WHERE id = $1`, [hank])
    expect(p.rows[0].erased_at).toBeNull()
  })
})
