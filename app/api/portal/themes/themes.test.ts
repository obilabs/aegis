import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { encodeThemeCode } from '@obilabs/ui-foundation'

const state: {
  signedIn: boolean
  admin: boolean
  rows: Array<{ id: string; name: string; accent: string }>
  orgTheme: string | null
  userMode: string | null
  inserts: unknown[][]
  updates: unknown[][]
  settings: unknown[][]
  modes: unknown[][]
  audit: Array<Record<string, unknown>>
  duplicate: boolean
} = {
  signedIn: true, admin: true, rows: [], orgTheme: null, userMode: null,
  inserts: [], updates: [], settings: [], modes: [], audit: [], duplicate: false,
}

vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string, params: unknown[]) => {
      if (/^\s*INSERT INTO ui_themes/.test(sql)) {
        if (state.duplicate) throw Object.assign(new Error('dup'), { code: '23505' })
        state.inserts.push(params)
        return { rows: [] }
      }
      if (/^\s*INSERT INTO ui_theme_settings/.test(sql)) {
        state.settings.push(params)
        return { rows: [] }
      }
      if (/^\s*UPDATE users SET theme_mode/.test(sql)) {
        state.modes.push(params)
        return { rows: [] }
      }
      if (/^\s*UPDATE ui_themes/.test(sql)) {
        state.updates.push(params)
        return { rows: [] }
      }
      if (/FROM ui_theme_settings/.test(sql)) {
        const key = params[1]
        const row = state.orgTheme ? [{ theme_key: state.orgTheme }] : []
        return { rows: key === undefined ? row : row.filter((r) => r.theme_key === key) }
      }
      if (/SELECT theme_mode FROM users/.test(sql)) return { rows: [{ theme_mode: state.userMode }] }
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
vi.mock('@/lib/access', () => ({
  requireUser: async () =>
    state.signedIn
      ? { userId: 'user-1', orgId: 'org-1', email: 'a@b', perms: {} }
      : NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
}))
vi.mock('@/lib/permissions', () => ({ hasCapabilityOrAdmin: async () => state.admin }))
vi.mock('@/lib/audit', () => ({
  getClientIp: () => null,
  logAudit: (o: Record<string, unknown>) => state.audit.push(o),
}))

const list = await import('./route')
const one = await import('./[id]/route')
const org = await import('./organization/route')
const mode = await import('./mode/route')

const req = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/api/portal/themes', {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const ocean = { name: 'Ocean', accent: '#2563eb' }

beforeEach(() => {
  Object.assign(state, {
    signedIn: true, admin: true, rows: [], orgTheme: null, userMode: null,
    inserts: [], updates: [], settings: [], modes: [], audit: [], duplicate: false,
  })
})

describe('GET /api/portal/themes', () => {
  it('refuses a visitor who is not signed in', async () => {
    state.signedIn = false
    expect((await list.GET(req('GET'))).status).toBe(401)
  })

  it('gives anyone signed in the themes, the organisation theme and their own mode', async () => {
    state.admin = false
    state.rows = [{ id: 'custom-a1', ...ocean }]
    state.orgTheme = 'custom-a1'
    state.userMode = 'system'
    const res = await list.GET(req('GET'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ themes: state.rows, organization_theme: 'custom-a1', mode: 'system', can_manage: false })
  })

  it('falls back to the Aegis theme and no mode when nothing is set, or the chosen theme is gone', async () => {
    expect(await (await list.GET(req('GET'))).json()).toMatchObject({ organization_theme: 'aegis', mode: null })
    state.orgTheme = 'custom-removed'
    expect(await (await list.GET(req('GET'))).json()).toMatchObject({ organization_theme: 'aegis' })
  })
})

describe('POST /api/portal/themes', () => {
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
    expect(state.inserts[0]).toEqual(['org-1', theme.id, 'Ocean', '#2563eb', 'user-1'])
    expect(state.audit[0]).toMatchObject({ action: 'theme_created', entityName: 'Ocean' })
  })

  it('refuses a colour that is hard to read, and says why', async () => {
    const res = await list.POST(req('POST', { ...ocean, accent: '#fde047' }))
    expect(res.status).toBe(400)
    expect((await res.json()).problems.join(' ')).toMatch(/button text/)
    expect(state.inserts).toHaveLength(0)
  })

  it('refuses extra fields, including the base it used to take', async () => {
    expect((await list.POST(req('POST', { ...ocean, organization_id: 'other' }))).status).toBe(400)
    expect((await list.POST(req('POST', { ...ocean, mode: 'dark' }))).status).toBe(400)
  })

  it('adds a theme from a code copied out of another product', async () => {
    const code = encodeThemeCode({ id: 'custom-elsewhere', ...ocean })
    const res = await list.POST(req('POST', { code }))
    expect(res.status).toBe(201)
    expect(state.inserts[0].slice(2, 4)).toEqual(['Ocean', '#2563eb'])
  })

  it('points a built-in theme code at the list instead of copying it', async () => {
    const res = await list.POST(req('POST', { code: encodeThemeCode('helios') }))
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
    state.rows = [{ id: 'custom-a1', ...ocean }]
  })

  it('refuses someone who is not an administrator', async () => {
    state.admin = false
    expect((await one.PATCH(req('PATCH', { name: 'Sea' }), params('custom-a1'))).status).toBe(403)
    expect((await one.DELETE(req('DELETE'), params('custom-a1'))).status).toBe(403)
    expect(state.updates).toHaveLength(0)
  })

  it('changes a theme and checks the result again', async () => {
    const ok = await one.PATCH(req('PATCH', { name: 'Sea' }), params('custom-a1'))
    expect(ok.status).toBe(200)
    expect(state.updates[0]).toEqual(['org-1', 'custom-a1', 'Sea', '#2563eb'])
    expect(state.audit[0]).toMatchObject({ action: 'theme_updated', oldValues: { name: 'Ocean', accent: '#2563eb' } })

    // Fine on a light page, too dark for links in dark mode: refused.
    expect((await one.PATCH(req('PATCH', { accent: '#1e1b4b' }), params('custom-a1'))).status).toBe(400)
  })

  it('removes a theme and records it', async () => {
    const res = await one.DELETE(req('DELETE'), params('custom-a1'))
    expect(res.status).toBe(200)
    expect(state.updates[0]).toEqual(['org-1', 'custom-a1'])
    expect(state.audit[0]).toMatchObject({ action: 'theme_deleted', entityName: 'Ocean' })
  })

  it("will not remove the organisation's theme", async () => {
    state.orgTheme = 'custom-a1'
    const res = await one.DELETE(req('DELETE'), params('custom-a1'))
    expect(res.status).toBe(409)
    expect(state.updates).toHaveLength(0)
  })

  it('answers 404 for a theme that does not exist', async () => {
    expect((await one.PATCH(req('PATCH', { name: 'x' }), params('custom-zz'))).status).toBe(404)
    expect((await one.DELETE(req('DELETE'), params('custom-zz'))).status).toBe(404)
  })
})

describe('PUT /api/portal/themes/organization', () => {
  it('refuses someone who is not an administrator', async () => {
    state.admin = false
    expect((await org.PUT(req('PUT', { theme: 'helios' }))).status).toBe(403)
    expect(state.settings).toHaveLength(0)
  })

  it('sets a built-in or an own theme, and records old and new', async () => {
    state.rows = [{ id: 'custom-a1', ...ocean }]
    expect((await org.PUT(req('PUT', { theme: 'helios' }))).status).toBe(200)
    expect(state.settings[0]).toEqual(['org-1', 'helios', 'user-1'])
    expect(state.audit[0]).toMatchObject({
      action: 'theme_organization_set', entityName: 'Helios', oldValues: { theme: 'aegis' }, newValues: { theme: 'helios' },
    })
    expect((await org.PUT(req('PUT', { theme: 'custom-a1' }))).status).toBe(200)
    expect(state.audit[1]).toMatchObject({ entityName: 'Ocean' })
  })

  it('refuses a theme that does not exist', async () => {
    expect((await org.PUT(req('PUT', { theme: 'custom-zz' }))).status).toBe(404)
    expect((await org.PUT(req('PUT', { theme: 'helios-dark' }))).status).toBe(404)
    expect(state.settings).toHaveLength(0)
  })
})

describe('PUT /api/portal/themes/mode', () => {
  it('saves the signed-in person’s own choice, for anyone signed in', async () => {
    state.admin = false
    for (const m of ['light', 'dark', 'system']) {
      expect((await mode.PUT(req('PUT', { mode: m }))).status).toBe(200)
    }
    expect(state.modes).toEqual([
      ['user-1', 'org-1', 'light'],
      ['user-1', 'org-1', 'dark'],
      ['user-1', 'org-1', 'system'],
    ])
  })

  it('refuses anything else, and visitors who are not signed in', async () => {
    expect((await mode.PUT(req('PUT', { mode: 'sepia' }))).status).toBe(400)
    expect((await mode.PUT(req('PUT', { mode: 'dark', userId: 'someone-else' }))).status).toBe(400)
    state.signedIn = false
    expect((await mode.PUT(req('PUT', { mode: 'dark' }))).status).toBe(401)
    expect(state.modes).toHaveLength(0)
  })
})
