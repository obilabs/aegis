/**
 * /api/v1 with a browser session: the session goes through the same
 * permission check as an API key.
 *
 * The test finds every v1 route handler on disk, calls it as a signed-in
 * member (role permissions kb:read and ai:write, ticket access own) and
 * requires a 401 or 403 with no database read. A new v1 handler that answers
 * a member fails here unless it is public or limited to the caller's own rows
 * (ALLOWED, lib/route-access-allowed.ts) or listed in MEMBER_MAY_CALL below,
 * each with the reason. The list endpoints are then
 * checked for the rows a person may see: a session or personal key gets the
 * account's ticket access; an org-owned key does not.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { ApiAuthContext } from '@/lib/api-auth'
import { ALLOWED } from '@/lib/route-access-allowed'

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
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }))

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
 * v1 handlers that call a guard and still answer a member, because a member
 * holding kb:read and ai:write may use them. Exact: a stale entry fails.
 */
const MEMBER_MAY_CALL: Record<string, string> = {
  'v1/ai/chat POST': 'a member chats with the assistant in the end-user context',
  'v1/ai/escalate POST': "turns the caller's own chat session into a ticket (owner checked)",
  'v1/ai/sessions GET': "the caller's own chat sessions (every session only for an administrator)",
  'v1/ai/sessions/[id]/messages GET': "the caller's own chat session (owner checked)",
  'v1/ai/sessions/resolve POST': "marks the caller's own chat session resolved (owner checked)",
  'v1/kb/public/article/[slug] GET': 'a published article the viewer may read (kb-visibility); others are 404',
}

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
        if (key in ALLOWED || key in MEMBER_MAY_CALL) return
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
    expect(Object.keys(MEMBER_MAY_CALL).filter(k => !present.has(k))).toEqual([])
    expect(Object.keys(MEMBER_MAY_CALL).filter(k => k in ALLOWED)).toEqual([])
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

describe('GET /api/v1/contacts', () => {
  it('refuses deleted people to a non-administrator session', async () => {
    const { GET } = await import('@/app/api/v1/contacts/route')
    as({ permissions: ['people:read'] })
    const res = await GET(new NextRequest('https://aegis.example/api/v1/contacts?include_deleted=true'))
    expect(res.status).toBe(403)
    expect(dbCalls).toEqual([])
  })
})
