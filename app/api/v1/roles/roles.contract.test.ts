/**
 * /api/v1/roles and /api/v1/roles/{id} serve core's roles.list, roles.get,
 * roles.create, roles.update and roles.delete: replies strict-parse with
 * parseCoreReply (ticket_access and account_count included), bodies are core's
 * roleCreate / roleUpdate, refusals are core's error shape. Ticket access is
 * core's roles.ticket_access (NULL allowed, read as 'own'); a role holding a
 * name that is not an Aegis permission is refused; built-in roles stay fixed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const ID = '50000000-0000-4000-8000-000000000001'
const NEW_ID = '50000000-0000-4000-8000-000000000002'
const AT = new Date('2026-12-14T10:00:00Z')

type Row = {
  id: string; name: string; description: string | null; is_built_in: boolean
  permissions: string[]; ticket_access: 'own' | 'team' | 'all' | null; account_count: number
  created_at: Date; updated_at: Date
}

const state = {
  level: 'admin' as 'admin' | 'staff' | 'end_user',
  roles: [] as Row[],
  calls: [] as Array<{ sql: string; params: unknown[] }>,
}

const role = (over: Partial<Row> = {}): Row => ({
  id: ID, name: 'Desk', description: null, is_built_in: false, permissions: ['tickets:write'],
  ticket_access: 'all', account_count: 2, created_at: AT, updated_at: AT, ...over,
})

vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => ({ user: { id: ADMIN, email: 'a@x.test' } })) } },
}))
vi.mock('@/lib/org', () => ({
  getOrgId: vi.fn(async () => ORG),
  getAuthContext: vi.fn(async () => ({ session: { user: { id: ADMIN, email: 'a@x.test' } }, userId: ADMIN, orgId: ORG })),
}))
vi.mock('@/lib/permissions', () => ({
  isAdmin: vi.fn(async () => state.level === 'admin'),
  getAccountRoleNames: vi.fn(async () => []),
  getTicketAccessFilter: vi.fn(),
  getUserPermissions: vi.fn(async () => ({
    permissions: state.level === 'admin' ? ['admin:full'] : [],
    ticketAccess: state.level === 'end_user' ? 'own' : 'team',
    adminAccess: state.level === 'admin',
  })),
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(), getClientIp: () => null }))
vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    state.calls.push({ sql, params })
    const s = sql.trim()
    if (/^(BEGIN|COMMIT|ROLLBACK)/.test(s)) return { rows: [], rowCount: 0 }
    if (/FROM accounts/.test(s)) return { rows: [{ id: ADMIN }], rowCount: 1 }
    if (/^INSERT INTO roles/.test(s)) {
      state.roles.push(role({ id: NEW_ID, name: params[1] as string, description: params[2] as string | null, permissions: [], ticket_access: null, account_count: 0 }))
      return { rows: [{ id: NEW_ID }], rowCount: 1 }
    }
    if (/^UPDATE roles SET ticket_access/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])!
      r.ticket_access = params[1] as Row['ticket_access']
      return { rows: [], rowCount: 1 }
    }
    if (/^UPDATE roles SET/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])!
      if (/name = \$3/.test(s)) r.name = params[2] as string
      return { rows: [], rowCount: 1 }
    }
    if (/^INSERT INTO role_permissions/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])!
      r.permissions = [...new Set([...r.permissions, ...(params[1] as string[])])].sort()
      return { rows: [], rowCount: 1 }
    }
    if (/^DELETE FROM role_permissions/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])!
      r.permissions = r.permissions.filter(p => (params[1] as string[]).includes(p))
      return { rows: [], rowCount: 0 }
    }
    if (/^DELETE FROM roles/.test(s)) {
      state.roles = state.roles.filter(x => x.id !== params[0])
      return { rows: [], rowCount: 1 }
    }
    if (/AS shape FROM roles/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])
      return { rows: r ? [{ shape: { permissions: r.permissions, ticket_access: r.ticket_access ?? 'own' } }] : [], rowCount: r ? 1 : 0 }
    }
    if (/SELECT is_built_in FROM roles/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])
      return { rows: r ? [{ is_built_in: r.is_built_in }] : [], rowCount: r ? 1 : 0 }
    }
    if (/role_account_count/.test(s) && /WHERE r\.id = \$1/.test(s)) {
      const r = state.roles.find(x => x.id === params[0])
      return { rows: r ? [{ ...r }] : [], rowCount: r ? 1 : 0 }
    }
    if (/role_account_count/.test(s)) return { rows: state.roles.map(r => ({ ...r })), rowCount: state.roles.length }
    return { rows: [], rowCount: 0 }
  }
  const client = { query: vi.fn(run), release: vi.fn() }
  return {
    pool: { query: vi.fn(run), connect: vi.fn(async () => client) },
    query: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows,
    queryOne: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows[0] ?? null,
  }
})

const list = await import('./route')
const item = await import('./[id]/route')
const params = (id = ID) => ({ params: Promise.resolve({ id }) })
const req = (method: string, body?: unknown, path = 'roles') =>
  new NextRequest(`https://aegis.example/api/v1/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  state.level = 'admin'
  state.roles = [role(), role({ id: '50000000-0000-4000-8000-000000000003', name: 'member', is_built_in: true, permissions: ['kb:read'], ticket_access: 'own', account_count: 5 })]
  state.calls = []
})

describe('roles.list and roles.get', () => {
  it('reply in core role shape, with ticket_access and account_count from core', async () => {
    const res = await list.GET(req('GET'))
    expect(res.status).toBe(200)
    const body = parseCoreReply('roles.list', await res.json())
    expect(body.data.find(r => r.id === ID)).toMatchObject({ ticket_access: 'all', account_count: 2, is_built_in: false })
    const sql = state.calls.find(c => /role_account_count/.test(c.sql))!.sql
    // Fails if the reply goes back to Aegis's side table or its own count.
    expect(sql).toMatch(/r\.ticket_access/)
    expect(sql).not.toMatch(/aegis_role_settings/)

    const one = await item.GET(req('GET', undefined, `roles/${ID}`), params())
    expect(parseCoreReply('roles.get', await one.json()).data.name).toBe('Desk')
  })

  it('a role with no ticket access set is served as NULL (core); Aegis reads it as own', async () => {
    state.roles[0].ticket_access = null
    const body = parseCoreReply('roles.get', await (await item.GET(req('GET'), params())).json())
    expect(body.data.ticket_access).toBeNull()
  })

  it('an end user may not list roles; an unknown id is a 404 in the error shape', async () => {
    const missing = await item.GET(req('GET'), params('50000000-0000-4000-8000-0000000000ff'))
    expect(missing.status).toBe(404)
    errorReply.parse(await missing.json())
    state.level = 'end_user'
    expect((await list.GET(req('GET'))).status).toBe(403)
  })
})

describe('roles.create', () => {
  it('takes core roleCreate and replies with the core role; ticket access left out is own', async () => {
    const res = await list.POST(req('POST', { name: ' Field ', permissions: ['assets:read'] }))
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(201)
    const body = parseCoreReply('roles.create', await res.json())
    expect(body.data).toMatchObject({ id: NEW_ID, name: 'Field', permissions: ['assets:read'], ticket_access: 'own', account_count: 0 })
  })

  it('refuses the old nested body, a name that is not an Aegis permission, and a non-admin', async () => {
    const old = await list.POST(req('POST', { name: 'X', permissions: { permissions: [], ticket_access: 'own' } }))
    expect(old.status).toBe(400)
    errorReply.parse(await old.json())
    const helios = await list.POST(req('POST', { name: 'X', permissions: ['sync:write'] }))
    expect(helios.status).toBe(400)
    expect(errorReply.parse(await helios.json()).error.details).toEqual(['sync:write'])
    state.level = 'staff'
    expect((await list.POST(req('POST', { name: 'X', permissions: [] }))).status).toBe(403)
    expect(state.calls.some(c => /^INSERT INTO roles/.test(c.sql.trim()))).toBe(false)
  })
})

describe('roles.update and roles.delete', () => {
  it('PATCH sets ticket_access on core roles and replies with the role', async () => {
    const res = await item.PATCH(req('PATCH', { ticket_access: 'team', permissions: ['tickets:write', 'kb:write'] }), params())
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200)
    const body = parseCoreReply('roles.update', await res.json())
    expect(body.data).toMatchObject({ ticket_access: 'team', permissions: ['kb:write', 'tickets:write'] })
    expect(state.calls.some(c => /^UPDATE roles SET ticket_access/.test(c.sql.trim()))).toBe(true)
  })

  it('PATCH may clear ticket access to NULL', async () => {
    const body = parseCoreReply('roles.update', await (await item.PATCH(req('PATCH', { ticket_access: null }), params())).json())
    expect(body.data.ticket_access).toBeNull()
  })

  it('a built-in role keeps its name, permissions and ticket access', async () => {
    const builtIn = params('50000000-0000-4000-8000-000000000003')
    for (const b of [{ name: 'x' }, { permissions: ['admin:full'] }, { ticket_access: 'all' }]) {
      const res = await item.PATCH(req('PATCH', b), builtIn)
      expect(res.status).toBe(400)
      errorReply.parse(await res.json())
    }
    expect(state.roles[1]).toMatchObject({ ticket_access: 'own', permissions: ['kb:read'] })
    const del = await item.DELETE(req('DELETE'), builtIn)
    expect(del.status).toBe(400)
  })

  it('DELETE refuses a role still held (409), answers 204 for an unheld custom role', async () => {
    const held = await item.DELETE(req('DELETE'), params())
    expect(held.status).toBe(409)
    errorReply.parse(await held.json())
    state.roles[0].account_count = 0
    expect((await item.DELETE(req('DELETE'), params())).status).toBe(204)
    expect(state.roles.find(r => r.id === ID)).toBeUndefined()
  })
})
