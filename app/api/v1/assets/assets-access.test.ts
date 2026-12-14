/**
 * GET /api/v1/assets is one list for the portal and for integrations
 * (the portal's assets list merged into it):
 *
 *   - a browser session gets the portal's check, staff only;
 *   - a key still needs assets:read, and gets the fields it always had;
 *   - a personal key is also capped by its owner, who must be staff;
 *   - writes take a browser session only, so no key gains a write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import type { ApiAuthContext } from '@/lib/api-auth'

const ORG = '00000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000001'
const state = { staffSession: true, ownerIsStaff: true }
const sqls: string[] = []

vi.mock('@/lib/db', () => ({
  pool: {
    query: vi.fn(async (sql: string) => {
      sqls.push(sql.replace(/\s+/g, ' ').trim())
      if (/FROM assets a/.test(sql)) {
        return { rows: [{ id: 'a1', name: 'Laptop', assigned_to: 'Ann Lee', assigned_email: 'ann@x.test', contact_is_deleted: true }] }
      }
      return { rows: [] }
    }),
  },
}))
vi.mock('@/lib/api-auth', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-auth')>('@/lib/api-auth')
  return { ...actual, validateApiRequest: vi.fn(), logApiKeyCall: vi.fn() }
})
vi.mock('@/lib/access', () => ({
  requireStaff: vi.fn(async () =>
    state.staffSession
      ? { userId: USER, orgId: ORG }
      : NextResponse.json({ error: { code: 'forbidden', message: 'Staff access required' } }, { status: 403 })),
  isStaffIdentity: vi.fn(async () => state.ownerIsStaff),
}))
vi.mock('@/lib/org', () => ({ getAuthContext: vi.fn(async () => null) }))
vi.mock('@/lib/permissions', () => ({ getUserPermissions: vi.fn() }))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(), getClientIp: () => null }))

import { validateApiRequest } from '@/lib/api-auth'
const { GET, POST } = await import('./route')

function as(ctx: Partial<ApiAuthContext>) {
  vi.mocked(validateApiRequest).mockResolvedValue({
    userId: USER, orgId: ORG, authMethod: 'session', permissions: [], ...ctx,
  } as ApiAuthContext)
}
const list = () => GET(new NextRequest('https://aegis.example/api/v1/assets'))
const assetReads = () => sqls.filter(s => /FROM assets a/.test(s))
const key = (keyType: ApiAuthContext['keyType'], permissions: ApiAuthContext['permissions']) =>
  ({ authMethod: 'aegis_bearer' as const, keyType, keyId: 'k', permissions })

beforeEach(() => {
  sqls.length = 0
  state.staffSession = true
  state.ownerIsStaff = true
})

describe('a browser session', () => {
  it('staff list the assets, with whether the assigned person has left', async () => {
    as({ permissions: [] })
    const res = await list()
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['data', 'next_cursor'])
    expect(body.data[0].contact_is_deleted).toBe(true)
  })

  it('a non-staff session is refused, even holding assets:read, before any asset is read', async () => {
    state.staffSession = false
    as({ permissions: ['assets:read'] })
    const res = await list()
    expect(res.status).toBe(403)
    expect(assetReads()).toEqual([])
  })
})

describe('an API key', () => {
  it('without assets:read is refused', async () => {
    for (const keyType of ['service', 'vendor', 'personal'] as const) {
      as(key(keyType, ['tickets:read']))
      const res = await list()
      expect(res.status).toBe(403)
      expect((await res.json()).error.code).toBe('insufficient_scope')
    }
    expect(assetReads()).toEqual([])
  })

  it('an organization key with assets:read lists the assets, without the portal-only field', async () => {
    for (const keyType of ['service', 'vendor'] as const) {
      as(key(keyType, ['assets:read']))
      const res = await list()
      expect(res.status).toBe(200)
      const row = (await res.json()).data[0]
      expect(row).not.toHaveProperty('contact_is_deleted')
      expect(row.assigned_email).toBe('ann@x.test')
    }
  })

  it('a personal key is capped by its owner: a non-staff owner is refused', async () => {
    state.ownerIsStaff = false
    as(key('personal', ['assets:read']))
    const res = await list()
    expect(res.status).toBe(403)
    expect(assetReads()).toEqual([])
    state.ownerIsStaff = true
    expect((await list()).status).toBe(200)
  })

  it('pages with limit and cursor (the old page / per_page / meta are gone)', async () => {
    as(key('service', ['assets:read']))
    const res = await GET(new NextRequest('https://aegis.example/api/v1/assets?limit=0'))
    expect(res.status).toBe(400)
    await GET(new NextRequest('https://aegis.example/api/v1/assets?limit=1'))
    expect(assetReads().at(-1)).toMatch(/LIMIT \$\d+ OFFSET \$\d+/)
  })

  it('cannot create an asset: writes take a browser session', async () => {
    as(key('service', ['admin:full']))
    const res = await POST(new NextRequest('https://aegis.example/api/v1/assets', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer aegis_x' },
      body: JSON.stringify({ name: 'Nope' }),
    }))
    expect(res.status).toBe(401)
    expect(sqls.filter(s => /INSERT INTO assets/.test(s))).toEqual([])
  })
})
