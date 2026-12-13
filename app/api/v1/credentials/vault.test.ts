/**
 * The credential vault under /api/v1/credentials keeps its rules:
 *
 *   - only a role holding credentials:read / :write / :delete reaches a
 *     handler, and a refusal reads no credential;
 *   - the list and the detail never carry an encrypted value;
 *   - revealing writes both access-log rows before the values are returned.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000001'
const CRED = '30000000-0000-4000-8000-000000000001'

const state = { granted: new Set<string>(), signedIn: true }
const sqls: string[] = []

const ROW = {
  id: CRED, name: 'Router', description: null, category: 'network', username: 'admin',
  uri: null, uri_type: null, is_important: false, expires_at: null, password_changed_at: null,
  tags: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  company_id: null, company_name: null,
  // What a careless SELECT * would also bring back.
  password_encrypted: 'enc:pw', otp_secret_encrypted: 'enc:otp', notes_encrypted: 'enc:notes',
}

vi.mock('@/lib/db', () => {
  const run = async (sql: string) => {
    sqls.push(sql.replace(/\s+/g, ' ').trim())
    if (/FROM accounts/.test(sql)) return [{ id: USER }]
    if (/FROM credentials/.test(sql)) return [ROW]
    if (/FROM credential_categories/.test(sql)) return [{ id: 'c1', name: 'Network' }]
    if (/INSERT INTO credentials/.test(sql)) return [{ id: CRED, name: 'Router', created_at: ROW.created_at }]
    return []
  }
  return {
    query: vi.fn(run),
    queryOne: vi.fn(async (sql: string) => (await run(sql))[0] ?? null),
    pool: { query: vi.fn(async (sql: string) => ({ rows: await run(sql) })) },
  }
})
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => (state.signedIn ? { user: { id: USER, email: 'a@x.test', name: 'A' } } : null)) } },
}))
vi.mock('@/lib/org', () => ({
  getOrgId: vi.fn(async () => ORG),
  getAuthContext: vi.fn(async () =>
    state.signedIn ? { session: { user: { id: USER, email: 'a@x.test', name: 'A' } }, userId: USER, orgId: ORG } : null),
}))
vi.mock('@/lib/permissions', () => ({
  hasPermission: vi.fn(async (_user: string, permission: string) => state.granted.has(permission)),
}))
vi.mock('@/lib/encryption', () => ({
  encrypt: (v: string) => `enc:${v}`,
  decrypt: (v: string) => v.replace(/^enc:/, 'plain:'),
}))
vi.mock('@/lib/item-links', () => ({ countRelatedItems: vi.fn(async () => new Map()) }))

const list = await import('./route')
const categories = await import('./categories/route')
const one = await import('./[id]/route')
const reveal = await import('./[id]/reveal/route')

const params = { params: Promise.resolve({ id: CRED }) }
const req = (method: string, path = '', body?: unknown) =>
  new NextRequest(`https://aegis.example/api/v1/credentials${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

const credentialReads = () => sqls.filter(s => /FROM credentials|INTO credentials|UPDATE credentials|credential_categories|credential_reveal_log|credential_access_log/.test(s))

/** Every handler with the permission it needs. */
const HANDLERS: Array<[string, string, () => Promise<Response>]> = [
  ['GET list', 'credentials:read', () => list.GET(req('GET'))],
  ['POST', 'credentials:write', () => list.POST(req('POST', '', { name: 'New', password: 'pw' }))],
  ['GET categories', 'credentials:read', () => categories.GET(req('GET', '/categories'))],
  ['GET one', 'credentials:read', () => one.GET(req('GET', `/${CRED}`), params)],
  ['PUT', 'credentials:write', () => one.PUT(req('PUT', `/${CRED}`, { name: 'Renamed' }), params)],
  ['DELETE', 'credentials:delete', () => one.DELETE(req('DELETE', `/${CRED}`), params)],
  ['reveal', 'credentials:read', () => reveal.POST(req('POST', `/${CRED}/reveal`), params)],
]

beforeEach(() => {
  sqls.length = 0
  state.granted = new Set()
  state.signedIn = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('who reaches the vault', () => {
  for (const [name, permission] of HANDLERS) {
    it(`${name}: refused without ${permission}, before any credential is read`, async () => {
      // Every other vault permission, but not this one.
      state.granted = new Set(['credentials:read', 'credentials:write', 'credentials:delete'].filter(p => p !== permission))
      const handler = HANDLERS.find(h => h[0] === name)![2]
      const res = await handler()
      expect(res.status).toBe(403)
      const body = await res.json()
      expect(() => errorReply.parse(body)).not.toThrow()
      expect(credentialReads()).toEqual([])
    })

    it(`${name}: allowed with ${permission}`, async () => {
      state.granted = new Set([permission])
      const handler = HANDLERS.find(h => h[0] === name)![2]
      const res = await handler()
      expect(res.status).toBeLessThan(300)
    })
  }

  it('a signed-out caller is refused by every handler', async () => {
    state.signedIn = false
    state.granted = new Set(['credentials:read', 'credentials:write', 'credentials:delete'])
    for (const [, , handler] of HANDLERS) {
      const res = await handler()
      expect([401, 403]).toContain(res.status)
    }
    expect(credentialReads()).toEqual([])
  })
})

describe('encrypted values stay out of lists and the detail', () => {
  it('the list selects no encrypted column and returns none', async () => {
    state.granted = new Set(['credentials:read'])
    const res = await list.GET(req('GET'))
    expect(res.status).toBe(200)
    const select = sqls.find(s => /FROM credentials c/.test(s))!
    expect(select).not.toMatch(/_encrypted/)
    const body = await res.json()
    expect(body.data).toHaveLength(1)
    const text = JSON.stringify(body)
    expect(text).not.toMatch(/enc:|_encrypted|password"|otpSecret|"notes"/)
  })

  it('the detail selects no encrypted column and returns none', async () => {
    state.granted = new Set(['credentials:read'])
    const res = await one.GET(req('GET', `/${CRED}`), params)
    expect(res.status).toBe(200)
    expect(sqls.find(s => /FROM credentials c/.test(s))).not.toMatch(/_encrypted/)
    expect(JSON.stringify(await res.json())).not.toMatch(/enc:|_encrypted|password"|otpSecret|"notes"/)
  })

  it('creating stores the secrets encrypted and answers without them', async () => {
    state.granted = new Set(['credentials:write'])
    const res = await list.POST(req('POST', '', { name: 'New', password: 'pw', otpSecret: 'otp', notes: 'n' }))
    expect(res.status).toBe(201)
    expect(JSON.stringify(await res.json())).not.toMatch(/pw|otp|enc:/)
  })
})

describe('revealing is audited', () => {
  it('writes the access log and the reveal log before answering', async () => {
    state.granted = new Set(['credentials:read'])
    const res = await reveal.POST(req('POST', `/${CRED}/reveal`), params)
    expect(res.status).toBe(200)
    const access = sqls.findIndex(s => /INSERT INTO credential_access_log .*'reveal'/.test(s))
    const detail = sqls.findIndex(s => /INSERT INTO credential_reveal_log/.test(s))
    expect(access).toBeGreaterThanOrEqual(0)
    expect(detail).toBeGreaterThan(access)
    expect((await res.json()).data).toEqual({ password: 'plain:pw', otpSecret: 'plain:otp', notes: 'plain:notes' })
  })

  it('an unknown credential is not found and nothing is logged as revealed', async () => {
    state.granted = new Set(['credentials:read'])
    const { queryOne } = await import('@/lib/db')
    vi.mocked(queryOne).mockResolvedValueOnce(null)
    const res = await reveal.POST(req('POST', `/${CRED}/reveal`), params)
    expect(res.status).toBe(404)
    expect(sqls.filter(s => /credential_reveal_log|credential_access_log/.test(s))).toEqual([])
  })
})
