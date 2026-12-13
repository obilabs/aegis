/**
 * /api/v1/locations serves core's locations.list (strict-parsed with
 * parseCoreReply), staff only as before; /api/v1/locations/sites (the
 * pickers' "create new" with city and country) answers core's location.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const SITE = '40000000-0000-4000-8000-000000000001'
const CITY = '40000000-0000-4000-8000-000000000002'
const state = { staff: true }
const sqls: Array<{ sql: string; params: unknown[] }> = []

const siteRow = () => ({
  id: SITE, parent_id: CITY, parent_name: 'Lagos', name: 'Head office', type: 'site', code: null,
  address_line1: null, address_line2: null, postal_code: null, timezone: null, is_active: true,
  created_at: new Date('2026-01-01T00:00:00Z'), updated_at: new Date('2026-01-02T00:00:00Z'),
})

vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    sqls.push({ sql: sql.replace(/\s+/g, ' ').trim(), params })
    if (/SELECT l\.id, l\.parent_id/.test(sql)) return { rows: [siteRow()] }
    return { rows: [] }
  }
  const client = { query: vi.fn(run), release: vi.fn() }
  return { pool: { query: vi.fn(run), connect: vi.fn(async () => client) } }
})
vi.mock('@/lib/location-places', () => ({ saveSite: vi.fn(async () => SITE) }))
vi.mock('@/lib/access', () => ({
  requireStaff: vi.fn(async () =>
    state.staff
      ? { userId: 'u', orgId: ORG }
      : NextResponse.json({ error: { code: 'forbidden', message: 'Staff access required' } }, { status: 403 })),
}))

const list = await import('./route')
const sites = await import('./sites/route')

beforeEach(() => {
  sqls.length = 0
  state.staff = true
})

describe('GET /api/v1/locations (core locations.list)', () => {
  it('replies in the core shape', async () => {
    const res = await list.GET(new NextRequest('https://aegis.example/api/v1/locations?type=site'))
    expect(res.status).toBe(200)
    const body = parseCoreReply('locations.list', await res.json())
    expect(body.data[0].name).toBe('Head office')
    expect(body.next_cursor).toBeNull()
    expect(sqls[0].params).toContain('site')
  })

  it('refuses a non-staff caller before reading', async () => {
    state.staff = false
    const res = await list.GET(new NextRequest('https://aegis.example/api/v1/locations'))
    expect(res.status).toBe(403)
    expect(sqls).toEqual([])
  })

  it('refuses an unknown type in the error shape', async () => {
    const res = await list.GET(new NextRequest('https://aegis.example/api/v1/locations?type=planet'))
    expect(res.status).toBe(400)
    errorReply.parse(await res.json())
  })
})

describe('POST /api/v1/locations/sites', () => {
  const post = (body: unknown) => sites.POST(new NextRequest('https://aegis.example/api/v1/locations/sites', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }))

  it('creates a site and answers core\'s location', async () => {
    const res = await post({ name: 'Head office', city: 'Lagos', country: 'Nigeria' })
    expect(res.status).toBe(201)
    const body = parseCoreReply('locations.get', await res.json())
    expect(body.data.type).toBe('site')
  })

  it('refuses an unknown field and a non-staff caller', async () => {
    expect((await post({ name: 'x', state: 'y' })).status).toBe(400)
    state.staff = false
    expect((await post({ name: 'x' })).status).toBe(403)
  })
})
