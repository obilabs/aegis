/**
 * The assign and view routes each add a row to ticket_history, using the
 * table's own columns (database/init.sql): action, field_name, old_value,
 * new_value, notes. Against a real database built the way a fresh install
 * builds it; runs only when AEGIS_TEST_DATABASE_URL is set (the CI database
 * job), in one transaction that is rolled back.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import pg from 'pg'

const h = vi.hoisted(() => ({
  db: null as unknown as import('pg').Client,
  orgId: '',
  viewer: null as null | { account: string; email: string },
}))

vi.mock('@/lib/db', () => {
  const run = (sql: string, params?: unknown[]) => h.db.query(sql, params as unknown[])
  return {
    pool: { query: run },
    query: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows,
    queryOne: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows[0] ?? null,
  }
})
vi.mock('@/lib/auth', () => ({
  auth: {
    api: {
      getSession: async () => (h.viewer ? { user: { id: h.viewer.account, email: h.viewer.email } } : null),
    },
  },
}))
vi.mock('@/lib/org', () => ({
  getOrgId: async () => h.orgId,
  getAuthContext: async () =>
    h.viewer
      ? { session: { user: { id: h.viewer.account, email: h.viewer.email } }, userId: h.viewer.account, orgId: h.orgId }
      : null,
}))
vi.mock('@/lib/triage-worker', () => ({ queueTriageJob: async () => {} }))

import { grantBootstrapOwner, syncBuiltInRoles } from '@/lib/role-store'
import * as assign from './assign/route'
import * as view from './view/route'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

suite('ticket_history rows from assign and view (database)', () => {
  let account = ''
  let newStatus = ''
  let ticketNumber = 0

  const req = (path: string, method: string, json?: unknown) =>
    new NextRequest('https://aegis.example' + path, {
      method,
      headers: { 'content-type': 'application/json' },
      body: json === undefined ? undefined : JSON.stringify(json),
    })
  const params = (id: string) => ({ params: Promise.resolve({ id }) })

  async function ticket(): Promise<string> {
    const t = await h.db.query(
      `INSERT INTO tickets (organization_id, ticket_number, subject, status_id)
       VALUES ($1, $2, 'Printer jam', $3) RETURNING id`,
      [h.orgId, 900000 + ++ticketNumber, newStatus],
    )
    return t.rows[0].id
  }
  const history = async (id: string) =>
    (await h.db.query(
      `SELECT user_id, action, field_name, old_value, new_value, notes
         FROM ticket_history WHERE ticket_id = $1 ORDER BY created_at`,
      [id],
    )).rows

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    const org = await h.db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('Ticket history test', now()) RETURNING id`)
    h.orgId = org.rows[0].id
    await syncBuiltInRoles(h.db, h.orgId)
    const email = 'olive@tickethistory.test'
    const p = await h.db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', 'olive', $2) RETURNING id`,
      [h.orgId, email],
    )
    const a = await h.db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [h.orgId, p.rows[0].id, email],
    )
    account = a.rows[0].id
    await grantBootstrapOwner(h.db, h.orgId, account)
    h.viewer = { account, email }

    const s = await h.db.query(
      `INSERT INTO ticket_statuses (organization_id, name, is_default) VALUES ($1, 'New', true) RETURNING id`,
      [h.orgId],
    )
    newStatus = s.rows[0].id
    await h.db.query(`INSERT INTO ticket_statuses (organization_id, name, is_default) VALUES ($1, 'Open', false)`, [h.orgId])
  })

  afterAll(async () => {
    if (!h.db) return
    await h.db.query('ROLLBACK')
    await h.db.end()
  })

  it('assigning a ticket records who it went to', async () => {
    const id = await ticket()
    const res = await assign.PATCH(req(`/api/v1/tickets/${id}/assign`, 'PATCH', { assigned_to: account }), params(id))
    expect(res.status).toBe(200)
    expect(await history(id)).toEqual([
      { user_id: account, action: 'assignment', field_name: 'assigned_to', old_value: null, new_value: account, notes: null },
    ])
  })

  it('the first view of a new ticket records the move to Open', async () => {
    const id = await ticket()
    const res = await view.POST(req(`/api/v1/tickets/${id}/view`, 'POST'), params(id))
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ transitioned: true })
    expect(await history(id)).toEqual([
      {
        user_id: account, action: 'status_change', field_name: 'status',
        old_value: 'New', new_value: 'Open', notes: 'Auto-transitioned on first view',
      },
    ])
  })
})
