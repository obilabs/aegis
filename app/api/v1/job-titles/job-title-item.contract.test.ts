/**
 * /api/v1/job-titles/{id} serves core's job_titles.get, job_titles.update and
 * job_titles.delete (moved from the settings routes); the settings list reads
 * the inactive titles with include_inactive=true and the entitlement counts
 * from /api/v1/job-titles/counts. Writes stay administrators only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const ID = '40000000-0000-4000-8000-000000000001'

const state = {
  level: 'admin' as 'admin' | 'staff' | 'end_user',
  calls: [] as Array<{ sql: string; params: unknown[] }>,
  found: true,
}

const row = {
  id: ID, name: 'Engineer', description: null, is_active: false,
  created_at: new Date('2026-12-01T10:00:00Z'), updated_at: new Date('2026-12-02T10:00:00Z'),
}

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
vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    state.calls.push({ sql, params })
    if (/FROM accounts/.test(sql)) return { rows: [{ id: ADMIN }] }
    if (/FROM job_title_entitlements/.test(sql)) return { rows: [{ id: ID, n: 3 }] }
    if (/job_titles/.test(sql)) return { rows: state.found ? [row] : [] }
    return { rows: [] }
  }
  return {
    pool: { query: vi.fn(run) },
    query: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows,
    queryOne: async (sql: string, p?: unknown[]) => (await run(sql, p)).rows[0] ?? null,
  }
})

const item = await import('./[id]/route')
const list = await import('./route')
const counts = await import('./counts/route')
const params = { params: Promise.resolve({ id: ID }) }
const req = (method: string, body?: unknown, path = `job-titles/${ID}`) =>
  new NextRequest(`https://aegis.example/api/v1/${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

beforeEach(() => {
  state.level = 'admin'
  state.calls = []
  state.found = true
})

describe('/api/v1/job-titles/{id}', () => {
  it('GET replies with the core job title', async () => {
    const res = await item.GET(req('GET'), params)
    expect(res.status).toBe(200)
    expect(parseCoreReply('job_titles.get', await res.json()).data.id).toBe(ID)
  })

  it('PATCH takes the strict core body and replies with the core job title', async () => {
    const res = await item.PATCH(req('PATCH', { name: ' Engineer ', is_active: false }), params)
    expect(res.status).toBe(200)
    parseCoreReply('job_titles.update', await res.json())
    const update = state.calls.find(c => c.sql.startsWith('UPDATE job_titles'))!
    expect(update.params).toEqual(['Engineer', false, ID, ORG])
  })

  it('PATCH refuses a field core does not have (the old department) without writing', async () => {
    const res = await item.PATCH(req('PATCH', { name: 'x', department: 'IT' }), params)
    expect(res.status).toBe(400)
    errorReply.parse(await res.json())
    expect(state.calls.some(c => c.sql.startsWith('UPDATE'))).toBe(false)
  })

  it('DELETE answers 204; an unknown id is a 404 in the error shape', async () => {
    expect((await item.DELETE(req('DELETE'), params)).status).toBe(204)
    state.found = false
    const res = await item.DELETE(req('DELETE'), params)
    expect(res.status).toBe(404)
    errorReply.parse(await res.json())
  })

  it('staff may read but not change; an end user may not read', async () => {
    state.level = 'staff'
    expect((await item.GET(req('GET'), params)).status).toBe(200)
    for (const res of [await item.PATCH(req('PATCH', { name: 'x' }), params), await item.DELETE(req('DELETE'), params)]) {
      expect(res.status).toBe(403)
      errorReply.parse(await res.json())
    }
    state.level = 'end_user'
    expect((await item.GET(req('GET'), params)).status).toBe(403)
  })
})

describe('the settings list', () => {
  it('include_inactive=true lists inactive titles too; without it, active only', async () => {
    await list.GET(req('GET', undefined, 'job-titles?include_inactive=true'))
    expect(state.calls.at(-1)!.params.at(-1)).toBe(true)
    await list.GET(req('GET', undefined, 'job-titles'))
    expect(state.calls.at(-1)!.params.at(-1)).toBe(false)
  })

  it('counts?by=entitlements gives each title its entitlement count; staff only', async () => {
    const res = await counts.GET(req('GET', undefined, 'job-titles/counts?by=entitlements'))
    expect(await res.json()).toEqual({ data: { by: 'entitlements', counts: { [ID]: 3 } } })
    expect((await counts.GET(req('GET', undefined, 'job-titles/counts?by=x'))).status).toBe(400)
    state.level = 'end_user'
    expect((await counts.GET(req('GET', undefined, 'job-titles/counts?by=entitlements'))).status).toBe(403)
  })
})
