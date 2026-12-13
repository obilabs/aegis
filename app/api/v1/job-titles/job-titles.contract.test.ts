/**
 * /api/v1/job-titles and /api/v1/employment-types serve core's
 * job_titles.list, job_titles.create and employment_types.list: each reply
 * strict-parses with parseCoreReply, each refusal with errorReply, and the
 * lists honour limit and next_cursor.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN = '20000000-0000-4000-8000-000000000001'

const state = {
  session: true,
  /** 'admin' | 'staff' | 'end_user' */
  level: 'admin' as 'admin' | 'staff' | 'end_user',
  rows: [] as Array<Record<string, unknown>>,
  inserted: [] as unknown[][],
  duplicate: false,
}

const row = (i: number) => ({
  id: `40000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  name: `Title ${String(i).padStart(3, '0')}`,
  description: i % 2 ? null : 'Does things',
  is_active: true,
  created_at: new Date('2026-12-01T10:00:00Z'),
  updated_at: new Date('2026-12-02T10:00:00Z'),
})

vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => (state.session ? { user: { id: ADMIN, email: 'a@x.test' } } : null)) } },
}))
vi.mock('@/lib/org', () => ({
  getOrgId: vi.fn(async () => ORG),
  getAuthContext: vi.fn(async () => (state.session ? { session: { user: { id: ADMIN, email: 'a@x.test' } }, userId: ADMIN, orgId: ORG } : null)),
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
vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    if (/FROM accounts/.test(sql)) return { rows: [{ id: ADMIN }] }
    if (/INSERT INTO job_titles/.test(sql)) {
      if (state.duplicate) throw Object.assign(new Error('duplicate'), { code: '23505' })
      state.inserted.push(params)
      return { rows: [{ ...row(999), name: params[1], description: params[2], is_active: params[3] }] }
    }
    if (/FROM (job_titles|employment_types)/.test(sql)) {
      const [, limit, offset] = params as [string, number, number]
      return { rows: state.rows.slice(offset, offset + limit) }
    }
    return { rows: [] }
  }
  return {
    pool: { query: vi.fn(run) },
    query: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows,
    queryOne: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows[0] ?? null,
  }
})

const jobTitles = await import('./route')
const employmentTypes = await import('../employment-types/route')

const get = (mod: { GET: (r: NextRequest) => Promise<Response> }, path: string, qs = '') =>
  mod.GET(new NextRequest(`https://aegis.example/api/v1/${path}${qs}`))
const post = (body: unknown) =>
  jobTitles.POST(new NextRequest('https://aegis.example/api/v1/job-titles', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }))

beforeEach(() => {
  state.session = true
  state.level = 'admin'
  state.rows = Array.from({ length: 25 }, (_, i) => row(i + 1))
  state.inserted = []
  state.duplicate = false
})

describe.each([
  ['job_titles.list', 'job-titles', jobTitles],
  ['employment_types.list', 'employment-types', employmentTypes],
] as const)('%s', (endpoint, path, mod) => {
  it('replies in the core shape and walks every page', async () => {
    const ids: string[] = []
    let qs = '?limit=10'
    for (let i = 0; i < 10; i++) {
      const res = await get(mod, path, qs)
      expect(res.status).toBe(200)
      const body = parseCoreReply(endpoint, await res.json())
      expect(body.data.length).toBeLessThanOrEqual(10)
      ids.push(...body.data.map(r => r.id))
      if (!body.next_cursor) break
      qs = `?limit=10&cursor=${body.next_cursor}`
    }
    expect(ids).toEqual(state.rows.map(r => r.id))
  })

  it('staff may list; an end user and a signed-out caller are refused in the error shape', async () => {
    state.level = 'staff'
    expect((await get(mod, path)).status).toBe(200)
    for (const [level, session, status] of [['end_user', true, 403], ['admin', false, 401]] as const) {
      state.level = level
      state.session = session
      const res = await get(mod, path)
      expect(res.status).toBe(status)
      errorReply.parse(await res.json())
    }
  })

  it('a bad limit is an error reply', async () => {
    const res = await get(mod, path, '?limit=501')
    expect(res.status).toBe(400)
    errorReply.parse(await res.json())
  })
})

describe('POST /api/v1/job-titles (job_titles.create)', () => {
  it('adds a job title and replies in the core shape', async () => {
    const res = await post({ name: '  Engineer ', description: 'Builds' })
    expect(res.status).toBe(201)
    const body = parseCoreReply('job_titles.create', await res.json())
    expect(body.data.name).toBe('Engineer')
    expect(state.inserted[0]).toEqual([ORG, 'Engineer', 'Builds', true, ADMIN])
  })

  it('every refusal is an error reply and writes nothing', async () => {
    const cases: Array<[number, () => Promise<Response>]> = [
      [400, () => post({ name: 'x', department: 'IT' })],
      [400, () => post({ name: '   ' })],
      [400, () => post({})],
      [400, () => post('not json')],
      [403, () => { state.level = 'staff'; return post({ name: 'x' }) }],
      [401, () => { state.session = false; return post({ name: 'x' }) }],
    ]
    for (const [status, call] of cases) {
      state.level = 'admin'
      state.session = true
      const res = await call()
      expect(res.status).toBe(status)
      errorReply.parse(await res.json())
    }
    expect(state.inserted).toEqual([])
  })

  it('a name already taken is a 409 error reply', async () => {
    state.duplicate = true
    const res = await post({ name: 'Engineer' })
    expect(res.status).toBe(409)
    expect(errorReply.parse(await res.json()).error.code).toBe('conflict')
  })
})
