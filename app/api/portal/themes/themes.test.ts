import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { encodeThemeCode } from '@obilabs/ui-foundation'

const state: {
  signedIn: boolean
  admin: boolean
  rows: Array<{ id: string; name: string; mode: string; accent: string }>
  inserts: unknown[][]
  updates: unknown[][]
  audit: Array<Record<string, unknown>>
  duplicate: boolean
} = { signedIn: true, admin: true, rows: [], inserts: [], updates: [], audit: [], duplicate: false }

vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[]) => {
      if (/^\s*INSERT INTO ui_themes/.test(sql)) {
        if (state.duplicate) throw Object.assign(new Error('dup'), { code: '23505' })
        state.inserts.push(params)
        return { rows: [] }
      }
      if (/^\s*UPDATE ui_themes/.test(sql)) {
        state.updates.push(params)
        return { rows: [] }
      }
      if (/FROM ui_themes/.test(sql)) {
        const key = params[1]
        return { rows: key ? state.rows.filter((r) => r.id === key) : state.rows }
      }
      return { rows: [] }
    },
  },
}))
vi.mock('@/lib/org', () => ({
  getAuthContext: async () => (state.signedIn ? { session: {}, userId: 'user-1', orgId: 'org-1' } : null),
}))
vi.mock('@/lib/permissions', () => ({ hasCapabilityOrAdmin: async () => state.admin }))
vi.mock('@/lib/audit', () => ({
  getClientIp: () => null,
  logAudit: (o: Record<string, unknown>) => state.audit.push(o),
}))

const list = await import('./route')
const one = await import('./[id]/route')

const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/portal/themes', {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
const params = (id: string) => ({ params: Promise.resolve({ id }) })

beforeEach(() => {
  Object.assign(state, { signedIn: true, admin: true, rows: [], inserts: [], updates: [], audit: [], duplicate: false })
})

describe('GET /api/portal/themes', () => {
  it('refuses a visitor who is not signed in', async () => {
    state.signedIn = false
    expect((await list.GET(req('GET'))).status).toBe(401)
  })

  it('lists the custom themes for any signed-in person, and says whether they can manage them', async () => {
    state.admin = false
    state.rows = [{ id: 'custom-a1', name: 'Ocean', mode: 'light', accent: '#2563eb' }]
    const res = await list.GET(req('GET'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ themes: state.rows, can_manage: false })
  })
})

describe('POST /api/portal/themes', () => {
  const ocean = { name: 'Ocean', mode: 'light', accent: '#2563eb' }

  it('refuses someone who is not an administrator', async () => {
    state.admin = false
    expect((await list.POST(req('POST', ocean))).status).toBe(403)
    expect(state.inserts).toHaveLength(0)
  })

  it('adds a readable theme and records it in the audit log', async () => {
    const res = await list.POST(req('POST', ocean))
    expect(res.status).toBe(201)
    const { theme } = await res.json()
    expect(theme).toMatchObject(ocean)
    expect(theme.id).toMatch(/^custom-[0-9a-f]{10}$/)
    expect(state.inserts[0]).toEqual(['org-1', theme.id, 'Ocean', 'light', '#2563eb', 'user-1'])
    expect(state.audit[0]).toMatchObject({ action: 'theme_created', entityName: 'Ocean' })
  })

  it('refuses a colour that white button text cannot sit on, and says why', async () => {
    const res = await list.POST(req('POST', { ...ocean, accent: '#fde047' }))
    expect(res.status).toBe(400)
    expect((await res.json()).problems.join(' ')).toMatch(/button text/)
    expect(state.inserts).toHaveLength(0)
  })

  it('refuses extra fields', async () => {
    expect((await list.POST(req('POST', { ...ocean, organization_id: 'other' }))).status).toBe(400)
  })

  it('adds a theme from a code copied out of another product', async () => {
    const code = encodeThemeCode({ id: 'custom-elsewhere', ...ocean, mode: 'light' })
    const res = await list.POST(req('POST', { code }))
    expect(res.status).toBe(201)
    expect(state.inserts[0].slice(2, 5)).toEqual(['Ocean', 'light', '#2563eb'])
  })

  it('points a built-in theme code at the theme list instead of copying it', async () => {
    const res = await list.POST(req('POST', { code: encodeThemeCode('helios-dark') }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/built-in/)
  })

  it('reports a name that is already taken', async () => {
    state.duplicate = true
    expect((await list.POST(req('POST', ocean))).status).toBe(409)
  })
})

describe('PATCH and DELETE /api/portal/themes/[id]', () => {
  beforeEach(() => {
    state.rows = [{ id: 'custom-a1', name: 'Ocean', mode: 'light', accent: '#2563eb' }]
  })

  it('refuses someone who is not an administrator', async () => {
    state.admin = false
    expect((await one.PATCH(req('PATCH', { name: 'Sea' }), params('custom-a1'))).status).toBe(403)
    expect((await one.DELETE(req('DELETE'), params('custom-a1'))).status).toBe(403)
    expect(state.updates).toHaveLength(0)
  })

  it('changes a theme and checks the result again', async () => {
    const ok = await one.PATCH(req('PATCH', { name: 'Sea', mode: 'dark' }), params('custom-a1'))
    expect(ok.status).toBe(200)
    expect(state.updates[0]).toEqual(['org-1', 'custom-a1', 'Sea', 'dark', '#2563eb'])
    expect(state.audit[0]).toMatchObject({ action: 'theme_updated', oldValues: { name: 'Ocean', mode: 'light', accent: '#2563eb' } })

    const bad = await one.PATCH(req('PATCH', { accent: '#1e1b4b', mode: 'dark' }), params('custom-a1'))
    expect(bad.status).toBe(400)
  })

  it('removes a theme and records it', async () => {
    const res = await one.DELETE(req('DELETE'), params('custom-a1'))
    expect(res.status).toBe(200)
    expect(state.updates[0]).toEqual(['org-1', 'custom-a1'])
    expect(state.audit[0]).toMatchObject({ action: 'theme_deleted', entityName: 'Ocean' })
  })

  it('answers 404 for a theme that does not exist', async () => {
    expect((await one.PATCH(req('PATCH', { name: 'x' }), params('custom-zz'))).status).toBe(404)
    expect((await one.DELETE(req('DELETE'), params('custom-zz'))).status).toBe(404)
  })
})
