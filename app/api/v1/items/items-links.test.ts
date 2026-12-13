/**
 * /api/v1/items/[type]/[id]/{related,people} keep their rules:
 *
 *   - links are read and written only through lib/item-links.ts (no SQL on
 *     item_links in these routes);
 *   - what a viewer sees is decided by lib/related-items.ts: an item they
 *     cannot see is 404, and a link needs edit rights on both ends;
 *   - changing the people of a service needs admin, as editing it does.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const A = '70000000-0000-4000-8000-000000000001'
const B = '70000000-0000-4000-8000-000000000002'
const C = '70000000-0000-4000-8000-000000000003'
const state = { seen: new Map<string, { canEdit: boolean }>(), ticketAccess: 'team' as 'own' | 'team' | 'all', admin: false }

vi.mock('@/lib/access', async () => {
  const actual = await vi.importActual<typeof import('@/lib/access')>('@/lib/access')
  const ctx = () => ({
    userId: 'u', orgId: ORG, email: 'a@x.test', roleNames: [],
    perms: { adminAccess: state.admin, ticketAccess: state.ticketAccess, permissions: [] },
  })
  return { ...actual, requireUser: vi.fn(async () => ctx()), requireStaff: vi.fn(async () => ctx()) }
})
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }))
vi.mock('@/lib/related-items', async () => {
  const actual = await vi.importActual<typeof import('@/lib/related-items')>('@/lib/related-items')
  return {
    ...actual,
    relatedViewer: vi.fn(async () => ({})),
    seeItem: vi.fn(async (_v: unknown, ref: { id: string }) => {
      const s = state.seen.get(ref.id)
      return s ? { type: 'asset', id: ref.id, name: ref.id, url: null, former: false, canEdit: s.canEdit } : null
    }),
    loadRelated: vi.fn(async () => ({ groups: [], hidden: 0, total: 0 })),
  }
})
vi.mock('@/lib/item-links', async () => {
  const actual = await vi.importActual<typeof import('@/lib/item-links')>('@/lib/item-links')
  return {
    ...actual,
    addLink: vi.fn(async () => 'l1'),
    removeLinks: vi.fn(async () => 1),
    listLinks: vi.fn(async () => []),
    addPerson: vi.fn(async () => true),
    removePerson: vi.fn(async () => true),
    listPeople: vi.fn(async () => []),
  }
})
vi.mock('@/lib/people-role-settings', async () => {
  const actual = await vi.importActual<typeof import('@/lib/people-role-settings')>('@/lib/people-role-settings')
  return { ...actual, getTrackedRoles: vi.fn(async () => [...actual.trackedRoles(undefined)]) }
})
vi.mock('@/lib/db', () => ({ pool: { query: vi.fn(async () => ({ rows: [{ '?column?': 1 }] })) } }))

import { addLink, addPerson, listLinks } from '@/lib/item-links'
const related = await import('./[type]/[id]/related/route')
const people = await import('./[type]/[id]/people/route')

const at = (type: string, id: string) => ({ params: Promise.resolve({ type, id }) })
const req = (method: string, body?: unknown) => new NextRequest('https://aegis.example/api/v1/items/x', {
  method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  state.seen = new Map()
  state.ticketAccess = 'team'
  state.admin = false
})

describe('related items', () => {
  it('an item the viewer cannot see is not found, and no link is read', async () => {
    const res = await related.GET(req('GET'), at('asset', A))
    expect(res.status).toBe(404)
    expect(listLinks).not.toHaveBeenCalled()
  })

  it('a visible item answers in the core shape', async () => {
    state.seen.set(A, { canEdit: true })
    const res = await related.GET(req('GET'), at('asset', A))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body)).toEqual(['data'])
    expect(body.data.item.id).toBe(A)
  })

  it('a link needs edit rights on both ends', async () => {
    state.seen.set(A, { canEdit: true })
    state.seen.set(B, { canEdit: false })
    const res = await related.POST(req('POST', { type: 'asset', id: B }), at('asset', A))
    expect(res.status).toBe(403)
    expect(addLink).not.toHaveBeenCalled()
  })

  it('a link to an item the viewer cannot see is not found', async () => {
    state.seen.set(A, { canEdit: true })
    const res = await related.POST(req('POST', { type: 'asset', id: C }), at('asset', A))
    expect(res.status).toBe(404)
    expect(addLink).not.toHaveBeenCalled()
  })

  it('an allowed link is added through addLink with the actor', async () => {
    state.seen.set(A, { canEdit: true })
    state.seen.set(B, { canEdit: true })
    const res = await related.POST(req('POST', { type: 'asset', id: B }), at('asset', A))
    expect(res.status).toBe(201)
    expect(vi.mocked(addLink).mock.calls[0][0]).toMatchObject({ orgId: ORG, actor: { userId: 'u' } })
  })
})

describe('people roles', () => {
  it('changing the people of a service needs admin', async () => {
    const res = await people.POST(req('POST', { contactId: B, role: 'service_owner' }), at('service', A))
    expect(res.status).toBe(403)
    expect(addPerson).not.toHaveBeenCalled()
  })
})

describe('these routes never touch item_links directly', () => {
  it('no SQL on item_links in the route files', () => {
    for (const f of ['[type]/[id]/related/route.ts', '[type]/[id]/people/route.ts']) {
      expect(readFileSync(join(__dirname, f), 'utf8'), f).not.toMatch(/\b(FROM|INTO|UPDATE|JOIN)\s+(public\.)?item_links\b/i)
    }
  })
})
