/**
 * /api/v1/features serves core's features.list and features.update: each
 * reply strict-parses with parseCoreReply, each error with errorReply, and
 * the list honours limit and next_cursor.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'
import { FEATURES } from '@/lib/features'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN = '20000000-0000-4000-8000-000000000001'

const state = {
  session: true as boolean,
  admin: true as boolean,
  flags: new Map<string, boolean>(),
}

vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: vi.fn(async () => (state.session ? { user: { id: ADMIN, email: 'a@x.test' } } : null)) } },
}))
vi.mock('@/lib/org', () => ({ getOrgId: vi.fn(async () => ORG) }))
vi.mock('@/lib/permissions', () => ({ isAdmin: vi.fn(async () => state.admin) }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(), getClientIp: () => null }))
vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    if (/FROM accounts/.test(sql)) return { rows: [{ id: ADMIN }] }
    if (/INSERT INTO feature_flags/.test(sql)) {
      state.flags.set(String(params[1]), params[2] === true)
      return { rows: [] }
    }
    if (/FROM feature_flags/.test(sql)) {
      return { rows: [...state.flags].map(([feature_key, is_enabled]) => ({ feature_key, is_enabled })) }
    }
    return { rows: [] }
  }
  return {
    pool: { query: vi.fn(run) },
    query: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows,
    queryOne: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows[0] ?? null,
  }
})

const list = await import('./route')
const item = await import('./[feature_key]/route')

const get = (qs = '') => list.GET(new NextRequest(`https://aegis.example/api/v1/features${qs}`))
const patch = (key: string, body: unknown) =>
  item.PATCH(
    new NextRequest(`https://aegis.example/api/v1/features/${key}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    { params: Promise.resolve({ feature_key: key }) },
  )

const total = Object.keys(FEATURES).length
const stable = Object.values(FEATURES).find(f => f.canDisable)!
const fixed = Object.values(FEATURES).find(f => !f.canDisable)

beforeEach(() => {
  state.session = true
  state.admin = true
  state.flags = new Map()
})

describe('GET /api/v1/features (features.list)', () => {
  it('replies in the core shape, signed in or not', async () => {
    for (const session of [true, false]) {
      state.session = session
      const res = await get('?limit=500')
      expect(res.status).toBe(200)
      const body = parseCoreReply('features.list', await res.json())
      expect(body.data).toHaveLength(total)
      expect(body.next_cursor).toBeNull()
    }
  })

  it('shows the organization choice over the default', async () => {
    state.flags.set(stable.key, !stable.defaultEnabled)
    const body = parseCoreReply('features.list', await (await get('?limit=500')).json())
    expect(body.data.find(f => f.feature_key === stable.key)!.is_enabled).toBe(!stable.defaultEnabled)
  })

  it('honours limit and carries next_cursor to the last page', async () => {
    const keys: string[] = []
    let qs = '?limit=10'
    for (let i = 0; i < 20; i++) {
      const body = parseCoreReply('features.list', await (await get(qs)).json())
      expect(body.data.length).toBeLessThanOrEqual(10)
      keys.push(...body.data.map(f => f.feature_key))
      if (!body.next_cursor) break
      qs = `?limit=10&cursor=${body.next_cursor}`
    }
    expect(keys).toEqual(Object.keys(FEATURES))
  })

  it('a bad limit is an error reply', async () => {
    const res = await get('?limit=0')
    expect(res.status).toBe(400)
    errorReply.parse(await res.json())
  })
})

describe('PATCH /api/v1/features/{feature_key} (features.update)', () => {
  it('turns a feature on and off, replying in the core shape', async () => {
    for (const on of [true, false]) {
      const res = await patch(stable.key, { is_enabled: on })
      expect(res.status).toBe(200)
      const body = parseCoreReply('features.update', await res.json())
      expect(body.data).toMatchObject({ feature_key: stable.key, is_enabled: on })
      expect(state.flags.get(stable.key)).toBe(on)
    }
  })

  it('every refusal is an error reply and changes nothing', async () => {
    const cases: Array<[number, () => Promise<Response>]> = [
      [400, () => patch(stable.key, { isEnabled: true })],
      [400, () => patch(stable.key, { is_enabled: true, acknowledge: true })],
      [400, () => patch(stable.key, 'not json')],
      [404, () => patch('no_such_feature', { is_enabled: true })],
      [403, async () => { state.admin = false; return patch(stable.key, { is_enabled: true }) }],
      [401, async () => { state.session = false; return patch(stable.key, { is_enabled: true }) }],
    ]
    if (fixed) cases.push([409, () => patch(fixed.key, { is_enabled: false })])
    for (const [status, call] of cases) {
      state.session = true
      state.admin = true
      const res = await call()
      expect(res.status).toBe(status)
      errorReply.parse(await res.json())
    }
    expect(state.flags.size).toBe(0)
  })
})
