/**
 * Who may call /api/v1/mtp/*, against a real database built the way a fresh
 * install builds it. Runs only when AEGIS_TEST_DATABASE_URL is set (the CI
 * database job); everything happens in one transaction that is rolled back.
 *
 *   - Only an Aegis MTP pairing key: a service, vendor or personal key gets
 *     403 forbidden_for_key_type whatever its scopes.
 *   - A pairing key works only after a successful handshake (paired_at):
 *     before it, every endpoint but /handshake refuses with 403 not_paired.
 *   - An unpaired key whose pairing window closed can do nothing: the
 *     handshake refuses it and so does every other endpoint, revoke included.
 *   - A revoked key is refused everywhere.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import pg from 'pg'

const h = vi.hoisted(() => ({
  db: null as unknown as import('pg').Client,
  orgId: '',
  viewer: null as null | { account: string; email: string },
  savepoint: 0,
}))

vi.mock('@/lib/db', () => {
  const run = (sql: string, params?: unknown[]) => h.db.query(sql, params as unknown[])
  const client = () => {
    const name = `route_tx_${++h.savepoint}`
    return {
      query: (sql: string, params?: unknown[]) => {
        const s = sql.trim().toUpperCase()
        if (s === 'BEGIN') return run(`SAVEPOINT ${name}`)
        if (s === 'COMMIT') return run(`RELEASE SAVEPOINT ${name}`)
        if (s === 'ROLLBACK') return run(`ROLLBACK TO SAVEPOINT ${name}`)
        return run(sql, params)
      },
      release: () => {},
    }
  }
  return {
    pool: { query: run, connect: async () => client() },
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
  getUserId: async () => h.viewer?.account,
  getAuthContext: async () =>
    h.viewer
      ? { session: { user: { id: h.viewer.account, email: h.viewer.email } }, userId: h.viewer.account, orgId: h.orgId }
      : null,
}))
// The per-call usage log is fire and forget into a partitioned table; keep it
// out of the test's transaction.
vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  return { ...actual, logApiKeyCall: () => {} }
})
vi.mock('@/lib/audit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/audit')>('@/lib/audit')
  return { ...actual, logAudit: () => {} }
})

import { grantBootstrapOwner, setAccountRoles, syncBuiltInRoles } from '@/lib/role-store'
import { hashApiKey } from '@/lib/api-keys'
import * as handshake from './handshake/route'
import * as revoke from './revoke/route'
import * as tickets from './tickets/route'
import * as ticketOne from './tickets/[id]/route'
import * as assignee from './tickets/[id]/assignee/route'
import * as comment from './tickets/[id]/comment/route'
import * as status from './tickets/[id]/status/route'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

type Key = 'service' | 'vendor' | 'personal' | 'fresh' | 'paired' | 'expired' | 'revoked'

const MISSING_TICKET = '00000000-0000-4000-8000-000000000001'
const ACTION_HEADERS = { 'x-aegis-action-ticket': 'MSP-12', 'x-aegis-acting-user-email': 'tech@msp.example' }

suite('MTP endpoints take only a paired MTP pairing key (database)', () => {
  const people = {} as Record<'owner' | 'technician', { account: string; email: string }>
  const tokens = {} as Record<Key, string>
  const ids = {} as Record<Key, string>

  function req(path: string, key: Key | null, init: { method?: string; json?: unknown } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'vitest', ...ACTION_HEADERS }
    if (key) headers.authorization = `Bearer ${tokens[key]}`
    return new NextRequest('https://aegis.example' + path, {
      method: init.method ?? 'GET',
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    })
  }
  const params = <T,>(p: T) => ({ params: Promise.resolve(p) })

  // Every endpoint but the handshake, each called with the given key.
  const ENDPOINTS: Record<string, (key: Key | null) => Promise<Response>> = {
    'GET /mtp/tickets': key => tickets.GET(req('/api/v1/mtp/tickets', key)),
    'GET /mtp/tickets/[id]': key => ticketOne.GET(req(`/api/v1/mtp/tickets/${MISSING_TICKET}`, key), params({ id: MISSING_TICKET })),
    'PATCH /mtp/tickets/[id]/assignee': key =>
      assignee.PATCH(
        req(`/api/v1/mtp/tickets/${MISSING_TICKET}/assignee`, key, { method: 'PATCH', json: { assignee_user_id: null } }),
        params({ id: MISSING_TICKET }),
      ),
    'POST /mtp/tickets/[id]/comment': key =>
      comment.POST(
        req(`/api/v1/mtp/tickets/${MISSING_TICKET}/comment`, key, { method: 'POST', json: { body: 'Hello', is_internal: false } }),
        params({ id: MISSING_TICKET }),
      ),
    'PATCH /mtp/tickets/[id]/status': key =>
      status.PATCH(
        req(`/api/v1/mtp/tickets/${MISSING_TICKET}/status`, key, { method: 'PATCH', json: { status_id: MISSING_TICKET } }),
        params({ id: MISSING_TICKET }),
      ),
    'POST /mtp/revoke': key => revoke.POST(req('/api/v1/mtp/revoke', key, { method: 'POST' })),
  }

  async function attempt(fn: () => Promise<Response>): Promise<Response> {
    await h.db.query('SAVEPOINT attempt')
    try {
      return await fn()
    } finally {
      await h.db.query('ROLLBACK TO SAVEPOINT attempt')
    }
  }

  async function person(name: string, role: string, granter: string | null) {
    const email = `${name}@mtpaccess.test`
    const p = await h.db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [h.orgId, name, email],
    )
    const a = await h.db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [h.orgId, p.rows[0].id, email],
    )
    const account = a.rows[0].id as string
    if (granter === null) await grantBootstrapOwner(h.db, h.orgId, account)
    else {
      const r = await h.db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [h.orgId, role])
      await setAccountRoles(h.db, account, [r.rows[0].id], granter)
    }
    return { account, email }
  }

  async function key(
    name: Key,
    type: 'service' | 'vendor' | 'personal' | 'mtp_pairing',
    extra: { account?: string; window?: string; paired?: boolean; revoked?: boolean } = {},
  ) {
    const token = `aegis_mtpaccess_${name}_${Math.random().toString(36).slice(2)}`
    const r = await h.db.query(
      `INSERT INTO api_keys (organization_id, name, key_type, key_prefix, key_hash, scopes, created_by, account_id,
                             pairing_window_expires_at, paired_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
               CASE WHEN $9::text IS NULL THEN NULL ELSE now() + $9::interval END,
               CASE WHEN $10 THEN now() END, CASE WHEN $11 THEN now() END)
       RETURNING id`,
      [h.orgId, name, type, token.slice(0, 12), hashApiKey(token), ['tickets:read', 'tickets:write'],
        people.owner.account, extra.account ?? null, extra.window ?? null, extra.paired === true, extra.revoked === true],
    )
    tokens[name] = token
    ids[name] = r.rows[0].id
  }

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    const org = await h.db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('MTP access test', now()) RETURNING id`)
    h.orgId = org.rows[0].id
    await syncBuiltInRoles(h.db, h.orgId)
    people.owner = await person('olive', 'owner', null)
    people.technician = await person('tara', 'technician', people.owner.account)

    await key('service', 'service')
    await key('vendor', 'vendor')
    await key('personal', 'personal', { account: people.technician.account })
    await key('fresh', 'mtp_pairing', { window: '15 minutes' })
    await key('paired', 'mtp_pairing', { window: '-1 day', paired: true })
    await key('expired', 'mtp_pairing', { window: '-1 minute' })
    await key('revoked', 'mtp_pairing', { window: '-1 day', paired: true, revoked: true })
  })

  afterAll(async () => {
    if (!h.db) return
    await h.db.query('ROLLBACK')
    await h.db.end()
  })

  describe('a service, vendor or personal key holding the scopes is refused', () => {
    for (const k of ['service', 'vendor', 'personal'] as const) {
      for (const [route, call] of Object.entries(ENDPOINTS)) {
        it(`${k} key: ${route} → 403`, async () => {
          const res = await attempt(() => call(k))
          expect(res.status).toBe(403)
          expect((await res.json()).error).toBe('forbidden_for_key_type')
        })
      }
    }
  })

  describe('a pairing key that never completed its handshake', () => {
    for (const [route, call] of Object.entries(ENDPOINTS)) {
      it(`inside its window: ${route} → 403 not_paired`, async () => {
        const res = await attempt(() => call('fresh'))
        expect(res.status).toBe(403)
        expect((await res.json()).error).toBe('not_paired')
      })
    }

    for (const [route, call] of Object.entries(ENDPOINTS)) {
      it(`window closed: ${route} → 403 not_paired`, async () => {
        const res = await attempt(() => call('expired'))
        expect(res.status).toBe(403)
      })
    }

    it('window closed: the handshake refuses it too', async () => {
      const res = await attempt(() => handshake.POST(req('/api/v1/mtp/handshake', 'expired', { method: 'POST' })))
      expect(res.status).toBe(401)
      expect((await res.json()).kind).toBe('window_closed')
    })

    it('works once the handshake succeeds', async () => {
      await h.db.query('SAVEPOINT pair')
      try {
        const shake = await handshake.POST(req('/api/v1/mtp/handshake', 'fresh', { method: 'POST' }))
        expect(shake.status).toBe(200)
        expect((await tickets.GET(req('/api/v1/mtp/tickets', 'fresh'))).status).toBe(200)
      } finally {
        await h.db.query('ROLLBACK TO SAVEPOINT pair')
      }
    })
  })

  describe('a paired pairing key', () => {
    it('lists tickets', async () => {
      expect((await attempt(() => ENDPOINTS['GET /mtp/tickets']('paired'))).status).toBe(200)
    })

    it('reaches the ticket handlers (a missing ticket reads as not found)', async () => {
      for (const route of ['GET /mtp/tickets/[id]', 'PATCH /mtp/tickets/[id]/assignee', 'POST /mtp/tickets/[id]/comment', 'PATCH /mtp/tickets/[id]/status']) {
        const res = await attempt(() => ENDPOINTS[route]('paired'))
        expect(res.status, route).toBe(404)
      }
    })

    it('revokes itself', async () => {
      const res = await attempt(() => ENDPOINTS['POST /mtp/revoke']('paired'))
      expect(res.status).toBe(200)
      expect((await res.json()).revoked).toBe(true)
    })
  })

  describe('a revoked pairing key is refused everywhere', () => {
    for (const [route, call] of Object.entries(ENDPOINTS)) {
      it(`${route} → 401`, async () => {
        expect((await attempt(() => call('revoked'))).status).toBe(401)
      })
    }
    it('POST /mtp/handshake → 401', async () => {
      expect((await attempt(() => handshake.POST(req('/api/v1/mtp/handshake', 'revoked', { method: 'POST' })))).status).toBe(401)
    })
  })

  it('a session is refused', async () => {
    h.viewer = people.owner
    try {
      const res = await attempt(() => ENDPOINTS['GET /mtp/tickets'](null))
      expect(res.status).toBe(403)
    } finally {
      h.viewer = null
    }
  })
})
