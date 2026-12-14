/**
 * Who may use the AI assistant routes with an API key, against a real
 * database built the way a fresh install builds it. Runs only when
 * AEGIS_TEST_DATABASE_URL is set (the CI database job); everything happens
 * in one transaction that is rolled back.
 *
 *   - A key goes through checkScope (lib/ai-caller.ts): it needs ai:write
 *     (core has no AI read permission), so a service or vendor key without
 *     it is refused on every route.
 *   - What a key sees comes from its own scopes: only admin:full shows other
 *     people's chat sessions. An organization key's userId is the admin who
 *     issued it, and that admin's role does not widen what the key sees.
 *   - A vendor key's writes need the action headers (412 without them);
 *     its reads do not.
 *   - Sessions are unchanged: an administrator sees every chat session, a
 *     member their own, a technician may read anyone's messages.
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
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => '127.0.0.1' }))

import { grantBootstrapOwner, setAccountRoles, syncBuiltInRoles } from '@/lib/role-store'
import { hashApiKey } from '@/lib/api-keys'
import * as chat from './chat/route'
import * as escalate from './escalate/route'
import * as sessions from './sessions/route'
import * as messages from './sessions/[id]/messages/route'
import * as resolve from './sessions/resolve/route'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

type Key = 'serviceNoScope' | 'vendorNoScope' | 'serviceAi' | 'vendorAi' | 'serviceAdmin'

suite('AI assistant routes: API keys need ai:write and see by their own scopes (database)', () => {
  const people: Record<'owner' | 'technician' | 'member', { account: string; email: string }> = {} as never
  const tokens = {} as Record<Key, string>
  let ownerSession = ''
  let memberSession = ''

  const ACTION_HEADERS = { 'x-aegis-action-ticket': 'MSP-12', 'x-aegis-acting-user-email': 'tech@msp.example' }

  function req(path: string, init: { method?: string; json?: unknown; key?: Key; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'vitest', ...init.headers }
    if (init.key) headers.authorization = `Bearer ${tokens[init.key]}`
    return new NextRequest('https://aegis.example' + path, {
      method: init.method ?? 'GET',
      headers,
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    })
  }
  const params = <T,>(p: T) => ({ params: Promise.resolve(p) })
  const as = (who: keyof typeof people | null) => { h.viewer = who ? people[who] : null }

  async function person(name: string, role: string, granter: string | null) {
    const email = `${name}@aiaccess.test`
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

  async function key(name: Key, type: 'service' | 'vendor', scopes: string[]) {
    const token = `aegis_aiaccess_${name}_${Math.random().toString(36).slice(2)}`
    await h.db.query(
      `INSERT INTO api_keys (organization_id, name, key_type, key_prefix, key_hash, scopes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [h.orgId, name, type, token.slice(0, 12), hashApiKey(token), scopes, people.owner.account],
    )
    tokens[name] = token
  }

  async function chatSession(owner: string, title: string) {
    const r = await h.db.query(
      `INSERT INTO ai_chat_sessions (organization_id, user_id, title) VALUES ($1, $2, $3) RETURNING id`,
      [h.orgId, owner, title],
    )
    await h.db.query(
      `INSERT INTO ai_chat_messages (session_id, role, content) VALUES ($1, 'user', 'hello')`,
      [r.rows[0].id],
    )
    return r.rows[0].id as string
  }

  // Every route, called the way a key would call it.
  const ROUTES: Record<string, (k: Key, headers?: Record<string, string>) => Promise<Response>> = {
    'POST /ai/chat': (k, headers) => chat.POST(req('/api/v1/ai/chat', { method: 'POST', key: k, headers, json: { message: 'hi' } })),
    'POST /ai/escalate': (k, headers) =>
      escalate.POST(req('/api/v1/ai/escalate', { method: 'POST', key: k, headers, json: { session_id: memberSession } })),
    'GET /ai/sessions': (k, headers) => sessions.GET(req('/api/v1/ai/sessions', { key: k, headers })),
    'GET /ai/sessions/[id]/messages': (k, headers) =>
      messages.GET(req(`/api/v1/ai/sessions/${memberSession}/messages`, { key: k, headers }), params({ id: memberSession })),
    'POST /ai/sessions/resolve': (k, headers) =>
      resolve.POST(req('/api/v1/ai/sessions/resolve', { method: 'POST', key: k, headers, json: { session_id: memberSession } })),
  }
  const WRITES = ['POST /ai/chat', 'POST /ai/escalate', 'POST /ai/sessions/resolve']

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    const org = await h.db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('AI access test', now()) RETURNING id`)
    h.orgId = org.rows[0].id
    await syncBuiltInRoles(h.db, h.orgId)

    people.owner = await person('olive', 'owner', null)
    people.technician = await person('tara', 'technician', people.owner.account)
    people.member = await person('mona', 'member', people.owner.account)

    ownerSession = await chatSession(people.owner.account, 'Olive asks')
    memberSession = await chatSession(people.member.account, 'Mona asks')

    await key('serviceNoScope', 'service', [])
    await key('vendorNoScope', 'vendor', [])
    await key('serviceAi', 'service', ['ai:write'])
    await key('vendorAi', 'vendor', ['ai:write'])
    await key('serviceAdmin', 'service', ['admin:full'])
  })

  afterAll(async () => {
    if (!h.db) return
    await h.db.query('ROLLBACK')
    await h.db.end()
  })

  describe('a key without ai:write is refused', () => {
    for (const [route, call] of Object.entries(ROUTES)) {
      for (const k of ['serviceNoScope', 'vendorNoScope'] as const) {
        it(`${route}: ${k} gets 403`, async () => {
          as(null)
          // Headers sent, so a vendor key reaches the scope check.
          const res = await call(k, ACTION_HEADERS)
          expect(res.status).toBe(403)
          expect((await res.json()).error.code).toBe('insufficient_scope')
        })
      }
    }
  })

  describe('a key with ai:write but not admin:full sees only its own sessions', () => {
    it('GET /ai/sessions does not list other people\'s sessions', async () => {
      as(null)
      const res = await ROUTES['GET /ai/sessions']('serviceAi')
      expect(res.status).toBe(200)
      const ids = (await res.json()).data.map((s: { id: string }) => s.id)
      expect(ids).not.toContain(memberSession)
    })

    it('GET /ai/sessions/[id]/messages of someone else\'s session is 403', async () => {
      as(null)
      expect((await ROUTES['GET /ai/sessions/[id]/messages']('serviceAi')).status).toBe(403)
    })

    it('POST /ai/sessions/resolve and /ai/escalate on someone else\'s session are 403', async () => {
      as(null)
      expect((await ROUTES['POST /ai/sessions/resolve']('serviceAi')).status).toBe(403)
      expect((await ROUTES['POST /ai/escalate']('serviceAi')).status).toBe(403)
    })

    it('a key holding admin:full sees every session', async () => {
      as(null)
      const res = await ROUTES['GET /ai/sessions']('serviceAdmin')
      expect(res.status).toBe(200)
      const ids = (await res.json()).data.map((s: { id: string }) => s.id)
      expect(ids).toEqual(expect.arrayContaining([memberSession, ownerSession]))
      expect((await ROUTES['GET /ai/sessions/[id]/messages']('serviceAdmin')).status).toBe(200)
    })
  })

  describe('a vendor key needs the action headers on writes', () => {
    for (const route of WRITES) {
      it(`${route}: no headers is 412`, async () => {
        as(null)
        const res = await ROUTES[route]('vendorAi')
        expect(res.status).toBe(412)
        expect((await res.json()).error.code).toBe('missing_action_context')
      })
    }

    it('reads do not need them', async () => {
      as(null)
      expect((await ROUTES['GET /ai/sessions']('vendorAi')).status).toBe(200)
    })

    it('with the headers, a write on its own session goes through', async () => {
      as(null)
      const res = await resolve.POST(req('/api/v1/ai/sessions/resolve', {
        method: 'POST', key: 'vendorAi', headers: ACTION_HEADERS, json: { session_id: ownerSession },
      }))
      expect(res.status).toBe(200)
    })
  })

  describe('sessions are unchanged', () => {
    it('an administrator lists every chat session', async () => {
      as('owner')
      const res = await sessions.GET(req('/api/v1/ai/sessions'))
      expect(res.status).toBe(200)
      const ids = (await res.json()).data.map((s: { id: string }) => s.id)
      expect(ids).toEqual(expect.arrayContaining([memberSession, ownerSession]))
    })

    it('a member lists only their own', async () => {
      as('member')
      const res = await sessions.GET(req('/api/v1/ai/sessions'))
      const ids = (await res.json()).data.map((s: { id: string }) => s.id)
      expect(ids).toEqual([memberSession])
    })

    it('a member reads their own messages and not another person\'s', async () => {
      as('member')
      expect((await messages.GET(req(`/api/v1/ai/sessions/${memberSession}/messages`), params({ id: memberSession }))).status).toBe(200)
      expect((await messages.GET(req(`/api/v1/ai/sessions/${ownerSession}/messages`), params({ id: ownerSession }))).status).toBe(403)
    })

    it('a technician reads anyone\'s messages', async () => {
      as('technician')
      expect((await messages.GET(req(`/api/v1/ai/sessions/${memberSession}/messages`), params({ id: memberSession }))).status).toBe(200)
    })

    it('a member resolves their own session, not another person\'s', async () => {
      as('member')
      expect((await resolve.POST(req('/api/v1/ai/sessions/resolve', { method: 'POST', json: { session_id: ownerSession } }))).status).toBe(403)
      expect((await resolve.POST(req('/api/v1/ai/sessions/resolve', { method: 'POST', json: { session_id: memberSession } }))).status).toBe(200)
    })
  })
})
