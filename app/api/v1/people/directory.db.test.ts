/**
 * The directory under /api/v1 (people, companies, departments, accounts and
 * the counts beside them), against a real database built the way a fresh
 * install builds it (core SQL, then database/init.sql). The real handlers run
 * with a browser session of each starting role; every reply strict-parses
 * with core's parseCoreReply. Runs only when AEGIS_TEST_DATABASE_URL is set
 * (the CI database job); everything happens in one transaction that is
 * rolled back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import pg from 'pg'
import { parseCoreReply } from '@obilabs/core'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

let db: pg.Client
let orgId = ''
let actor = ''
let actorEmail = ''

/**
 * The handlers' pool is the test's one client. Their own transactions become
 * savepoints, so nothing they commit outlives the test's transaction.
 */
const tx = (sql: string) => {
  const s = sql.trim().toUpperCase()
  if (s === 'BEGIN') return 'SAVEPOINT handler'
  if (s === 'COMMIT') return 'RELEASE SAVEPOINT handler'
  if (s === 'ROLLBACK') return 'ROLLBACK TO SAVEPOINT handler'
  return sql
}
vi.mock('@/lib/db', () => {
  const q = (sql: string, params?: unknown[]) => db.query(tx(sql), params as unknown[])
  return {
    pool: { query: q, connect: async () => ({ query: q, release: () => {} }) },
    query: async (sql: string, params?: unknown[]) => (await q(sql, params)).rows,
    queryOne: async (sql: string, params?: unknown[]) => (await q(sql, params)).rows[0] ?? null,
  }
})
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => ({ user: { id: actor, email: actorEmail }, session: { id: 's' } }) } },
}))
vi.mock('@/lib/org', async () => {
  const actual = await vi.importActual<typeof import('@/lib/org')>('@/lib/org')
  return {
    ...actual,
    getOrgId: async () => orgId,
    getAuthContext: async () => ({ userId: actor, orgId, session: { user: { id: actor, email: actorEmail } } }),
  }
})
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, logAuditOnClient: async () => null, getClientIp: () => null }))
vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  const { getUserPermissions } = await import('@/lib/permissions')
  return {
    ...actual,
    logApiKeyCall: () => {},
    validateApiRequest: async () => ({
      userId: actor, orgId, keyId: null, authMethod: 'session', keyType: null, keyOwnerUserId: null,
      permissions: (await getUserPermissions(actor)).permissions,
    }),
  }
})

const { grantBootstrapOwner, setAccountRoles, syncBuiltInRoles } = await import('@/lib/role-store')
const people = await import('./route')
const person = await import('./[id]/route')
const peopleCounts = await import('./counts/route')
const companies = await import('../companies/route')
const company = await import('../companies/[id]/route')
const address = await import('../companies/[id]/address/route')
const departments = await import('../departments/route')
const department = await import('../departments/[id]/route')
const accounts = await import('../accounts/route')
const invitations = await import('../accounts/invitations/route')
const accountRoles = await import('../accounts/roles/route')
const ticketCounts = await import('../tickets/counts/route')

const req = (path: string, method = 'GET', body?: unknown) =>
  new NextRequest(`http://localhost${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
const params = <T extends Record<string, string>>(p: T) => ({ params: Promise.resolve(p) })

suite('the directory under /api/v1 (database)', () => {
  const ids: Record<string, { person: string; account: string }> = {}

  async function account(name: string, role: string | null, owner: string | null) {
    const email = `${name}@directory.test`
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, last_name, email) VALUES ($1, 'staff', $2, 'Test', $3) RETURNING id`,
      [orgId, name, email],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [orgId, p.rows[0].id, email],
    )
    ids[name] = { person: p.rows[0].id, account: a.rows[0].id }
    if (role && owner) {
      const r = await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [orgId, role])
      await setAccountRoles(db, a.rows[0].id, [r.rows[0].id], owner)
    }
  }
  const as = (name: string) => { actor = ids[name].account; actorEmail = `${name}@directory.test` }

  beforeAll(async () => {
    // Invitation links come from BETTER_AUTH_URL only (lib/setup-tokens.ts).
    process.env.BETTER_AUTH_URL = 'https://aegis.directory.test'
    db = new pg.Client({ connectionString: url })
    await db.connect()
    await db.query('BEGIN')
    const org = await db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('Directory test', now()) RETURNING id`)
    orgId = org.rows[0].id
    await syncBuiltInRoles(db, orgId)
    await account('olive', null, null)
    await grantBootstrapOwner(db, orgId, ids.olive.account)
    await account('adam', 'admin', ids.olive.account)
    await account('tess', 'technician', ids.olive.account)
    await account('rita', 'reader', ids.olive.account)
    await account('mona', 'member', ids.olive.account)
  })

  afterAll(async () => {
    if (!db) return
    await db.query('ROLLBACK')
    await db.end()
  })

  let acme = ''
  let carl = ''

  describe('companies', () => {
    it('a technician creates a company with the directory fields, and the reply is core companies.create', async () => {
      as('tess')
      const res = await companies.POST(req('/api/v1/companies', 'POST', {
        name: ' Acme ', company_type: 'customer', abbreviation: 'ACM', industry: 'Retail',
        support_email: 'help@acme.test', account_number: 'A-1', tags: ['gold', ' gold ', 'east'],
        account_manager_id: ids.tess.person,
      }))
      expect(res.status).toBe(201)
      const { data } = parseCoreReply('companies.create', await res.json())
      acme = data.id
      expect(data.name).toBe('Acme')
      expect(data.tags).toEqual(['gold', 'east'])
      expect(data.account_manager_name).toBe('tess Test')
    })

    it("refuses 'client', which is not a company type", async () => {
      as('tess')
      expect((await companies.POST(req('/api/v1/companies', 'POST', { name: 'X', company_type: 'client' }))).status).toBe(400)
    })

    it('refuses an account manager who is not a current person', async () => {
      as('tess')
      const res = await company.PATCH(req(`/api/v1/companies/${acme}`, 'PATCH', { account_manager_id: '30000000-0000-4000-8000-000000000001' }), params({ id: acme }))
      expect(res.status).toBe(400)
    })

    it('keeps the address on the company site', async () => {
      as('tess')
      const put = await address.PUT(req(`/api/v1/companies/${acme}/address`, 'PUT', { address: '1 Main St', city: 'Halifax', country: 'Canada' }), params({ id: acme }))
      expect(put.status).toBe(200)
      const got = await (await address.GET(req(`/api/v1/companies/${acme}/address`), params({ id: acme }))).json()
      expect(got.data).toMatchObject({ address: '1 Main St', city: 'Halifax', country: 'Canada' })
      const c = parseCoreReply('companies.get', await (await company.GET(req(`/api/v1/companies/${acme}`), params({ id: acme }))).json())
      expect(c.data.location_id).toBe(got.data.location_id)
    })

    it('a member is refused', async () => {
      as('mona')
      expect((await companies.GET(req('/api/v1/companies'))).status).toBe(403)
    })
  })

  describe('people', () => {
    it('a technician creates a contact with flags and tags on the core columns', async () => {
      as('tess')
      const res = await people.POST(req('/api/v1/people', 'POST', {
        person_type: 'contact', company_id: acme, first_name: ' Carl ', last_name: 'Contact', email: 'Carl@Acme.test',
        is_vip: true, is_billing_contact: true, tags: ['key', 'key'], start_date: '2026-01-05',
      }))
      expect(res.status).toBe(201)
      const { data } = parseCoreReply('people.create', await res.json())
      carl = data.id
      expect(data).toMatchObject({ first_name: 'Carl', email: 'carl@acme.test', company_name: 'Acme', is_vip: true, is_billing_contact: true, tags: ['key'], start_date: '2026-01-05' })
    })

    it('account_id is shown only to a caller with accounts:read', async () => {
      as('tess') // technician: people:read, no accounts:read
      const t = parseCoreReply('people.get', await (await person.GET(req(`/api/v1/people/${ids.rita.person}`), params({ id: ids.rita.person }))).json())
      expect(t.data.account_id).toBeNull()
      as('rita') // reader: people:read and accounts:read
      const r = parseCoreReply('people.get', await (await person.GET(req(`/api/v1/people/${ids.rita.person}`), params({ id: ids.rita.person }))).json())
      expect(r.data.account_id).toBe(ids.rita.account)
    })

    it('lists in core shape and filters by company', async () => {
      as('tess')
      const res = await people.GET(req(`/api/v1/people?company_id=${acme}`))
      const body = parseCoreReply('people.list', await res.json())
      expect(body.data.map(p => p.id)).toEqual([carl])
    })

    it('a member is refused before any person is read', async () => {
      as('mona')
      expect((await people.GET(req('/api/v1/people'))).status).toBe(403)
      expect((await person.GET(req(`/api/v1/people/${carl}`), params({ id: carl }))).status).toBe(403)
    })

    it('a reader cannot create or change a person', async () => {
      as('rita')
      expect((await people.POST(req('/api/v1/people', 'POST', { first_name: 'No' }))).status).toBe(403)
      expect((await person.PATCH(req(`/api/v1/people/${carl}`, 'PATCH', { first_name: 'No' }), params({ id: carl }))).status).toBe(403)
    })

    it('refuses a manager loop as a 400 and writes nothing', async () => {
      as('tess')
      expect((await person.PATCH(req(`/api/v1/people/${ids.tess.person}`, 'PATCH', { reports_to_id: carl }), params({ id: ids.tess.person }))).status).toBe(200)
      const res = await person.PATCH(req(`/api/v1/people/${carl}`, 'PATCH', { reports_to_id: ids.tess.person, first_name: 'Changed' }), params({ id: carl }))
      expect(res.status).toBe(400)
      const row = await db.query(`SELECT first_name, reports_to_id FROM people WHERE id = $1`, [carl])
      expect(row.rows[0]).toEqual({ first_name: 'Carl', reports_to_id: null })
    })

    it('a person who becomes staff leaves their company', async () => {
      as('tess')
      const res = await person.PATCH(req(`/api/v1/people/${carl}`, 'PATCH', { person_type: 'staff' }), params({ id: carl }))
      const { data } = parseCoreReply('people.update', await res.json())
      expect(data.company_id).toBeNull()
      await person.PATCH(req(`/api/v1/people/${carl}`, 'PATCH', { person_type: 'contact', company_id: acme }), params({ id: carl }))
    })

    it('counts people per company and per department', async () => {
      as('tess')
      const res = await peopleCounts.GET(req('/api/v1/people/counts?by=company'))
      expect((await res.json()).data.counts[acme]).toBe(1)
    })

    it('deleting a person suspends their account and replies with the person', async () => {
      as('adam')
      const res = await person.DELETE(req(`/api/v1/people/${ids.mona.person}`, 'DELETE', { deleted_reason: 'Left' }), params({ id: ids.mona.person }))
      expect(res.status).toBe(200)
      const { data } = parseCoreReply('people.delete', await res.json())
      expect(data.deleted_reason).toBe('Left')
      expect(res.headers.get('X-Aegis-Released-Seats')).toBe(encodeURIComponent('[]'))
      const acc = await db.query(`SELECT status FROM accounts WHERE id = $1`, [ids.mona.account])
      expect(acc.rows[0].status).toBe('suspended')
    })

    it('a technician cannot delete a person (people:delete)', async () => {
      as('tess')
      expect((await person.DELETE(req(`/api/v1/people/${carl}`, 'DELETE'), params({ id: carl }))).status).toBe(403)
    })
  })

  describe('departments', () => {
    let it_ = ''
    it('create needs departments:write: a technician is refused', async () => {
      as('tess')
      expect((await departments.POST(req('/api/v1/departments', 'POST', { name: 'Nope' }))).status).toBe(403)
    })

    it('create keeps the code and description, and the reply is core departments.create', async () => {
      as('adam')
      const res = await departments.POST(req('/api/v1/departments', 'POST', { name: 'IT', code: 'IT-1', description: 'Support' }))
      expect(res.status).toBe(201)
      const { data } = parseCoreReply('departments.create', await res.json())
      it_ = data.id
      expect(data).toMatchObject({ name: 'IT', code: 'IT-1', description: 'Support', is_active: true })
    })

    it('an admin sets and clears the head; a head who is not a current person is refused', async () => {
      as('adam')
      const set = parseCoreReply('departments.update', await (await department.PATCH(req(`/api/v1/departments/${it_}`, 'PATCH', { head_id: ids.tess.person }), params({ id: it_ }))).json())
      expect(set.data.head_name).toBe('tess Test')
      const cleared = parseCoreReply('departments.update', await (await department.PATCH(req(`/api/v1/departments/${it_}`, 'PATCH', { head_id: null }), params({ id: it_ }))).json())
      expect(cleared.data.head_id).toBeNull()
      const bad = await department.PATCH(req(`/api/v1/departments/${it_}`, 'PATCH', { head_id: '30000000-0000-4000-8000-000000000001' }), params({ id: it_ }))
      expect(bad.status).toBe(400)
    })

    it('a department with sub-departments is not deleted; a department never sits below itself', async () => {
      as('adam')
      const child = parseCoreReply('departments.create', await (await departments.POST(req('/api/v1/departments', 'POST', { name: 'Desk', parent_id: it_ }))).json())
      expect((await department.PATCH(req(`/api/v1/departments/${it_}`, 'PATCH', { parent_id: child.data.id }), params({ id: it_ }))).status).toBe(400)
      expect((await department.DELETE(req(`/api/v1/departments/${it_}`, 'DELETE'), params({ id: it_ }))).status).toBe(409)
      expect((await department.DELETE(req(`/api/v1/departments/${child.data.id}`, 'DELETE'), params({ id: child.data.id }))).status).toBe(204)
      const list = parseCoreReply('departments.list', await (await departments.GET(req('/api/v1/departments'))).json())
      expect(list.data.map(d => d.name)).toEqual(['IT'])
    })

    it('headcounts come from the people counts', async () => {
      as('adam')
      await person.PATCH(req(`/api/v1/people/${ids.tess.person}`, 'PATCH', { department_id: it_ }), params({ id: ids.tess.person }))
      const res = await peopleCounts.GET(req('/api/v1/people/counts?by=department'))
      expect((await res.json()).data.counts[it_]).toBe(1)
    })
  })

  describe('accounts', () => {
    it('lists accounts and their roles in core shapes', async () => {
      as('tess') // technician: no accounts:read
      expect((await accounts.GET(req('/api/v1/accounts?status=active'))).status).toBe(403)
      as('adam')
      const list = parseCoreReply('accounts.list', await (await accounts.GET(req('/api/v1/accounts?status=active'))).json())
      expect(list.data.map(a => a.id)).toContain(ids.adam.account)
      expect(list.data.map(a => a.id)).not.toContain(ids.mona.account)
      const roles = await (await accountRoles.GET(req('/api/v1/accounts/roles'))).json()
      expect(roles.data.find((r: { account_id: string }) => r.account_id === ids.adam.account).role_name).toBe('admin')
    })

    it('an admin invites a new person with a role and gets a one-time link', async () => {
      as('adam')
      const tech = await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = 'technician'`, [orgId])
      const res = await invitations.POST(req('/api/v1/accounts/invitations', 'POST', {
        email: 'New@Directory.test', first_name: 'Nina', last_name: 'New', role_id: tech.rows[0].id,
      }))
      expect(res.status).toBe(201)
      const { data } = await res.json()
      expect(data.account.status).toBe('invited')
      expect(data.account.email).toBe('new@directory.test')
      expect(data.set_password_url).toMatch(/set-password|token/)
    })
  })

  describe('ticket counts per person or company', () => {
    it('need access to every ticket', async () => {
      as('tess') // technician: team ticket access
      expect((await ticketCounts.GET(req('/api/v1/tickets/counts?by=person'))).status).toBe(403)
      as('adam')
      const res = await ticketCounts.GET(req('/api/v1/tickets/counts?by=company'))
      expect(res.status).toBe(200)
      expect((await res.json()).data).toEqual({ by: 'company', counts: {} })
    })
  })
})
