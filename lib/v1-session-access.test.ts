/**
 * /api/v1 with a browser session: the session goes through the same
 * permission check as an API key.
 *
 * The test finds every v1 route handler on disk, calls it as a signed-in
 * member (role permissions kb:read and ai:write, ticket access own) and
 * requires a 401 or 403 with no database read. A new v1 handler that answers
 * a member fails here unless it is public or limited to the caller's own rows
 * (ALLOWED, lib/route-access-allowed.ts) or the access matrix
 * (lib/access-matrix.ts) allows a member, each with the reason. The list endpoints are then
 * checked for the rows a person may see: a session or personal key gets the
 * account's ticket access; an org-owned key does not.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { ApiAuthContext } from '@/lib/api-auth'
import { ALLOWED } from '@/lib/route-access-allowed'
import { CALLERS, expected, handlers } from '@/lib/access-matrix'

const dbCalls: string[] = []
let roleShape: { permissions: string[]; ticket_access: string } = { permissions: [], ticket_access: 'own' }

vi.mock('@/lib/db', () => {
  const run = async (sql: string) => {
    dbCalls.push(sql.replace(/\s+/g, ' ').trim())
    // getUserPermissions (ticket access) reads the account's role shape.
    if (/aegis_account_permissions/.test(sql)) return { rows: [{ permissions: roleShape }], rowCount: 1 }
    if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: 0 }], rowCount: 1 }
    return { rows: [], rowCount: 0 }
  }
  const pool = { query: vi.fn(run), connect: vi.fn(async () => ({ query: vi.fn(run), release: vi.fn() })) }
  return {
    pool,
    query: async (sql: string) => (await run(sql)).rows,
    queryOne: async (sql: string) => (await run(sql)).rows[0] ?? null,
  }
})

vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  return { ...actual, validateApiRequest: vi.fn(), logApiKeyCall: vi.fn() }
})
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => null) } },
  getSessionIncludingRecovery: vi.fn(async () => null),
}))

import { validateApiRequest } from '@/lib/api-auth'

const ROOT = join(__dirname, '..')
const V1 = join(ROOT, 'app', 'api', 'v1')
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const
const TICKET = '30000000-0000-4000-8000-000000000001'

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return routeFiles(full)
    return name === 'route.ts' ? [full] : []
  })
}

function urlFor(file: string): string {
  const rel = relative(join(ROOT, 'app'), file).split(sep).slice(0, -1).join('/')
  return 'https://aegis.example/' + rel.replace(/\[id\]/g, TICKET)
}

function as(ctx: Partial<ApiAuthContext>) {
  vi.mocked(validateApiRequest).mockResolvedValue({
    userId: '20000000-0000-4000-8000-000000000001',
    orgId: '00000000-0000-4000-8000-000000000001',
    authMethod: 'session',
    permissions: [],
    ...ctx,
  } as ApiAuthContext)
}

beforeEach(() => {
  dbCalls.length = 0
  roleShape = { permissions: [], ticket_access: 'own' }
})

const files = routeFiles(V1)

/**
 * v1 handlers that call a guard and still answer a member: those the access
 * matrix (lib/access-matrix.ts) allows the member role, with the reason in
 * its notes. The matrix's database test calls each of them as a member.
 */
const memberCaller = CALLERS.find(c => c.id === 'member')!
const MEMBER_MAY_CALL = new Set(
  handlers()
    .filter(h => !(h.key in ALLOWED) && expected(h.route, h.rule, memberCaller) === 'allow')
    .map(h => h.key),
)

function handlerKey(file: string, method: string): string {
  return relative(join(ROOT, 'app', 'api'), file).split(sep).slice(0, -1).join('/') + ' ' + method
}

describe('every /api/v1 handler refuses a member session', () => {
  it('finds the v1 routes', () => {
    expect(files.length).toBeGreaterThanOrEqual(9)
  })

  for (const file of files) {
    for (const method of METHODS) {
      it(`${relative(ROOT, file).split(sep).join('/')} ${method}`, async () => {
        const mod = await import(/* @vite-ignore */ file)
        const handler = mod[method]
        if (typeof handler !== 'function') return
        const key = handlerKey(file, method)
        if (key in ALLOWED || MEMBER_MAY_CALL.has(key)) return
        as({ permissions: ['kb:read', 'ai:write'] })
        const req = new NextRequest(urlFor(file), {
          method,
          headers: { 'content-type': 'application/json' },
          body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify({ subject: 's', description: 'd', body: 'b', is_internal: true }),
        })
        const res: Response = await handler(req, { params: Promise.resolve({ id: TICKET }) })
        expect([401, 403]).toContain(res.status)
        // Refused before any data was read.
        expect(dbCalls.filter(s => !/^SELECT .*aegis_account_permissions/.test(s))).toEqual([])
      })
    }
  }
})

describe('the member exceptions', () => {
  it('name only v1 handlers that exist and answer a member', async () => {
    const present = new Set<string>()
    for (const file of files) {
      const mod = await import(/* @vite-ignore */ file)
      for (const method of METHODS) if (typeof mod[method] === 'function') present.add(handlerKey(file, method))
    }
    expect([...MEMBER_MAY_CALL].filter(k => !present.has(k))).toEqual([])
    expect([...MEMBER_MAY_CALL].filter(k => k in ALLOWED)).toEqual([])
    // The handlers a member reaches through the key-or-session check.
    for (const k of ['v1/tickets GET', 'v1/tickets POST', 'v1/tickets/counts GET', 'v1/ai/chat POST']) {
      expect(MEMBER_MAY_CALL.has(k), k).toBe(true)
    }
  })
})

describe('sessions are checked like keys', () => {
  it('lets a session through when its role holds the permission', async () => {
    const { requireScope } = await import('@/lib/require-scope')
    as({ permissions: ['tickets:read'] })
    const res = await requireScope(new NextRequest('https://aegis.example/api/v1/tickets'), 'tickets:read')
    expect(res).not.toBeInstanceOf(Response)
  })

  it('refuses a session on the MTP endpoints even with the permission', async () => {
    const { requireScope } = await import('@/lib/require-scope')
    as({ permissions: ['admin:full'] })
    const res = await requireScope(new NextRequest('https://aegis.example/api/v1/mtp/tickets'), 'tickets:read')
    expect((res as Response).status).toBe(403)
  })
})

describe('GET /api/v1/tickets applies the account ticket access', () => {
  async function list(ctx: Partial<ApiAuthContext>) {
    const { GET } = await import('@/app/api/v1/tickets/route')
    as(ctx)
    const res = await GET(new NextRequest('https://aegis.example/api/v1/tickets'))
    expect(res.status).toBe(200)
    return dbCalls.find(s => s.startsWith('SELECT t.id')) ?? ''
  }

  it('limits a session whose role sees its own tickets', async () => {
    roleShape = { permissions: ['tickets:read'], ticket_access: 'own' }
    const sql = await list({ permissions: ['tickets:read'] })
    expect(sql).toMatch(/t\.created_by = \$2/)
  })

  it('limits a personal key the same way', async () => {
    roleShape = { permissions: ['tickets:read'], ticket_access: 'team' }
    const sql = await list({ authMethod: 'aegis_bearer', keyType: 'personal', keyId: 'k', permissions: ['tickets:read'] })
    expect(sql).toMatch(/team_members/)
  })

  it('does not limit a role that sees all tickets', async () => {
    roleShape = { permissions: ['tickets:read'], ticket_access: 'all' }
    const sql = await list({ permissions: ['tickets:read'] })
    expect(sql).not.toMatch(/created_by = \$/)
  })

  it('does not limit an org-owned service key', async () => {
    const sql = await list({ authMethod: 'aegis_bearer', keyType: 'service', keyId: 'k', permissions: ['tickets:read'] })
    expect(sql).not.toMatch(/created_by = \$/)
  })
})

describe('/api/v1/tickets for a member and for each key type', () => {
  const MEMBER: ApiAuthContext['permissions'] = ['kb:read', 'ai:write']
  async function call(method: 'GET' | 'POST', path: string, ctx: Partial<ApiAuthContext>, body?: unknown, headers: Record<string, string> = {}) {
    const mod = path.endsWith('/counts')
      ? await import('@/app/api/v1/tickets/counts/route')
      : await import('@/app/api/v1/tickets/route')
    as(ctx)
    const req = new NextRequest('https://aegis.example' + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return (mod as Record<string, (r: NextRequest) => Promise<Response>>)[method](req)
  }
  const ticketReads = () => dbCalls.filter(s => /FROM tickets t/.test(s))

  it('a member session lists only its own tickets', async () => {
    const res = await call('GET', '/api/v1/tickets', { permissions: MEMBER })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: [], next_cursor: null })
    expect(ticketReads()).toHaveLength(1)
    expect(ticketReads()[0]).toMatch(/t\.created_by = \$2/)
  })

  it('a member session counts only its own tickets', async () => {
    const res = await call('GET', '/api/v1/tickets/counts', { permissions: MEMBER })
    expect(res.status).toBe(200)
    expect(ticketReads()).toHaveLength(2)
    for (const q of ticketReads()) expect(q).toMatch(/t\.created_by = \$2/)
  })

  it("a member's personal key holds no tickets:read and is refused", async () => {
    const res = await call('GET', '/api/v1/tickets', { authMethod: 'aegis_bearer', keyType: 'personal', keyId: 'k', permissions: MEMBER })
    expect(res.status).toBe(403)
    expect((await res.json()).error.code).toBe('insufficient_scope')
    expect(ticketReads()).toEqual([])
  })

  it('a personal key with the scope gets only its owner\'s own tickets', async () => {
    roleShape = { permissions: ['tickets:read'], ticket_access: 'own' }
    const res = await call('GET', '/api/v1/tickets', { authMethod: 'aegis_bearer', keyType: 'personal', keyId: 'k', permissions: ['tickets:read'] })
    expect(res.status).toBe(200)
    expect(ticketReads()[0]).toMatch(/t\.created_by = \$2/)
  })

  it('a vendor or MTP key still needs the scope and sees the organization', async () => {
    for (const keyType of ['vendor', 'mtp_pairing'] as const) {
      dbCalls.length = 0
      const refused = await call('GET', '/api/v1/tickets', { authMethod: 'aegis_bearer', keyType, keyId: 'k', permissions: [] })
      expect(refused.status).toBe(403)
      const ok = await call('GET', '/api/v1/tickets', { authMethod: 'aegis_bearer', keyType, keyId: 'k', permissions: ['tickets:read'] })
      expect(ok.status).toBe(200)
      expect(ticketReads()[0]).not.toMatch(/created_by = \$/)
    }
  })

  it('a vendor key writing without the actor headers is refused before any write', async () => {
    const res = await call('POST', '/api/v1/tickets', { authMethod: 'aegis_bearer', keyType: 'vendor', keyId: 'k', permissions: ['tickets:write'] }, { subject: 's', description: 'd' })
    expect(res.status).toBe(412)
    expect((await res.json()).error.code).toBe('missing_action_context')
    expect(dbCalls.filter(s => /INSERT INTO tickets/.test(s))).toEqual([])
  })

  it('a member raises its own ticket from the portal, but not a change or problem', async () => {
    const res = await call('POST', '/api/v1/tickets', { permissions: MEMBER }, { subject: 's', description: 'd' })
    // The mocked INSERT returns no row; reaching it is what matters here.
    expect(dbCalls.some(s => /INSERT INTO tickets/.test(s))).toBe(true)
    expect(res.status).toBe(500)
    dbCalls.length = 0
    for (const type of ['change', 'problem']) {
      const refused = await call('POST', '/api/v1/tickets', { permissions: MEMBER }, { subject: 's', description: 'd', type })
      expect(refused.status).toBe(403)
    }
    expect(dbCalls.filter(s => /INSERT INTO tickets/.test(s))).toEqual([])
  })
})

describe('GET /api/v1/people', () => {
  it('refuses deleted people to a non-administrator session', async () => {
    const { GET } = await import('@/app/api/v1/people/route')
    as({ permissions: ['people:read'] })
    const res = await GET(new NextRequest('https://aegis.example/api/v1/people?include_deleted=true'))
    expect(res.status).toBe(403)
    expect(dbCalls).toEqual([])
  })

  it('shows whether a person has an account only with accounts:read', async () => {
    const { GET } = await import('@/app/api/v1/people/route')
    as({ permissions: ['people:read'] })
    await GET(new NextRequest('https://aegis.example/api/v1/people'))
    const read = dbCalls.find(s => /FROM people p/.test(s))!
    expect(read).toContain('NULL::uuid AS account_id')
    dbCalls.length = 0
    as({ permissions: ['people:read', 'accounts:read'] })
    await GET(new NextRequest('https://aegis.example/api/v1/people'))
    expect(dbCalls.find(s => /FROM people p/.test(s))).toMatch(/FROM accounts a WHERE a.person_id = p.id/)
  })
})

describe('counts beside the lists', () => {
  it('ticket counts per person or company need access to every ticket', async () => {
    const { GET } = await import('@/app/api/v1/tickets/counts/route')
    for (const by of ['person', 'company']) {
      dbCalls.length = 0
      as({ permissions: ['tickets:read'] })
      const res = await GET(new NextRequest(`https://aegis.example/api/v1/tickets/counts?by=${by}`))
      expect(res.status).toBe(403)
      expect(dbCalls.filter(s => /FROM tickets/.test(s))).toEqual([])
    }
  })
})
