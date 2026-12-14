import { beforeEach, describe, expect, it, vi } from 'vitest'

const { query, ticketFilter } = vi.hoisted(() => ({ query: vi.fn(), ticketFilter: vi.fn() }))
vi.mock('@/lib/db', () => ({ pool: { query } }))
vi.mock('@/lib/permissions', () => ({ getTicketAccessFilter: ticketFilter }))

import { groupRelated, seeItems, type RelatedViewer, type SeenItem } from './related-items'
import { countRelatedItems, type ItemLink } from './item-links'
import { PEOPLE_ROLES, linkRoleLabel, linkRolesFor } from './item-types'
import type { KbViewer } from './kb-visibility'

const ORG = '00000000-0000-4000-8000-000000000001'
const USER = '22222222-2222-4222-8222-222222222222'
const A1 = '11111111-1111-4111-8111-111111111111'
const A2 = '11111111-1111-4111-8111-111111111112'
const C1 = '33333333-3333-4333-8333-333333333333'
const K1 = '44444444-4444-4444-8444-444444444444'
const P1 = '55555555-5555-4555-8555-555555555555'

const kb: KbViewer = {
  user_id: USER, is_staff: false, contact_id: null, company_id: null,
  location_id: null, department_id: null, job_title_id: null, employment_type_id: null,
  group_ids: [],
}
const viewer = (perms: Partial<RelatedViewer['perms']>): RelatedViewer => ({
  userId: USER, orgId: ORG, roleNames: ['member'], kb,
  perms: { permissions: [], ticketAccess: 'own', adminAccess: false, ...perms },
})
const endUser = viewer({})
const tech = viewer({ ticketAccess: 'all' })
const vaultTech = viewer({ ticketAccess: 'all', permissions: ['credentials:read', 'credentials:write'] })

let n = 0
const link = (type: ItemLink['other']['type'], id: string, role: string | null = null, note: string | null = null): ItemLink => ({
  id: `link-${++n}`, other: { type, id }, role, note, createdBy: null, createdAt: new Date(),
})
const seen = (name: string, extra: Partial<SeenItem> = {}): SeenItem => ({
  id: 'x', name, url: `/x/${name}`, former: false, canEdit: true, ...extra,
})

beforeEach(() => {
  query.mockReset()
  query.mockResolvedValue({ rows: [], rowCount: 0 })
  ticketFilter.mockReset()
  ticketFilter.mockResolvedValue({ clause: '', params: [] })
})

describe('groupRelated', () => {
  it('groups by the other end\'s type in a fixed order, with counts, sorted by name', () => {
    const r = groupRelated({ type: 'kb_article', id: K1 }, [
      link('credential', C1),
      link('asset', A2),
      link('asset', A1),
    ], new Map([
      [`asset:${A1}`, seen('web-01')],
      [`asset:${A2}`, seen('db-01')],
      [`credential:${C1}`, seen('root')],
    ]))
    expect(r.groups.map(g => [g.type, g.count])).toEqual([['asset', 2], ['credential', 1]])
    expect(r.groups[0].items.map(i => i.name)).toEqual(['db-01', 'web-01'])
    expect(r.groups[0].label).toBe('Assets')
    expect(r).toMatchObject({ hidden: 0, total: 3 })
  })

  it('counts items the viewer cannot see as hidden, once each, and returns nothing about them', () => {
    const r = groupRelated({ type: 'kb_article', id: K1 }, [
      link('asset', A1),
      link('credential', C1, 'admin_login'),
      link('credential', C1, 'service_account'),
    ], new Map([[`asset:${A1}`, seen('web-01')]]))
    expect(r.hidden).toBe(1)
    expect(r.total).toBe(2)
    expect(JSON.stringify(r)).not.toContain(C1)
  })

  it('puts two links to the same item under one entry, each with its role and note', () => {
    const r = groupRelated({ type: 'asset', id: A1 }, [
      link('credential', C1, 'admin_login', 'local'),
      link('credential', C1, null),
    ], new Map([[`credential:${C1}`, seen('root')]]))
    expect(r.total).toBe(1)
    expect(r.groups[0].items[0].links.map(l => [l.role, l.roleLabel, l.note])).toEqual([
      ['admin_login', 'Admin login', 'local'],
      [null, null, null],
    ])
  })

  it('leaves people roles to the People section where the item has one, and shows them elsewhere', () => {
    const links = [link('contact', P1, 'owner'), link('contact', P1, 'primary')]
    const seenMap = new Map([[`contact:${P1}`, seen('Ann')]])
    const onAsset = groupRelated({ type: 'asset', id: A1 }, links, seenMap)
    expect(onAsset.groups[0].items[0].links.map(l => l.role)).toEqual(['primary'])
    const onArticle = groupRelated({ type: 'kb_article', id: K1 }, links, seenMap)
    expect(onArticle.groups[0].items[0].links.map(l => l.role)).toEqual(['owner', 'primary'])
  })

  it('does not count a hidden person whose only link is a People-section role', () => {
    const r = groupRelated({ type: 'asset', id: A1 }, [link('contact', P1, 'owner')], new Map())
    expect(r).toMatchObject({ hidden: 0, total: 0, groups: [] })
  })

  it('lists former items after current ones', () => {
    const r = groupRelated({ type: 'kb_article', id: K1 }, [link('asset', A1), link('asset', A2)], new Map([
      [`asset:${A1}`, seen('aaa', { former: true, url: null })],
      [`asset:${A2}`, seen('zzz')],
    ]))
    expect(r.groups[0].items.map(i => i.name)).toEqual(['zzz', 'aaa'])
  })
})

describe('seeItems: each type\'s own rule', () => {
  it('end users see no staff records and the database is not asked', async () => {
    for (const type of ['asset', 'contact', 'credential', 'domain', 'company'] as const) {
      expect((await seeItems(endUser, type, [A1])).size).toBe(0)
    }
    expect(query).not.toHaveBeenCalled()
  })

  it('credentials need the credentials permissions, not just staff, and only the name is read', async () => {
    expect((await seeItems(tech, 'credential', [C1])).size).toBe(0)
    expect(query).not.toHaveBeenCalled()
    query.mockResolvedValueOnce({ rows: [{ id: C1, name: 'root', former: false }] })
    const got = await seeItems(vaultTech, 'credential', [C1])
    expect(got.get(C1)).toMatchObject({ name: 'root', url: `/portal/credentials/${C1}`, canEdit: true })
    const sql = String(query.mock.calls[0][0])
    expect(sql).not.toMatch(/password|secret|otp|notes/i)
  })

  it('KB articles go through the shared visibility predicate, for end users too', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: K1, name: 'VPN', former: false, author_id: null, url_part: 'net/vpn' }] })
    const got = await seeItems(endUser, 'kb_article', [K1])
    expect(got.get(K1)).toMatchObject({ url: '/portal/kb/net/vpn', canEdit: false })
    const sql = String(query.mock.calls[0][0])
    expect(sql).toContain("a.visibility = 'public'")
    expect(sql).toContain("a.visibility = 'internal' AND FALSE")
  })

  it('a KB editor (kb:write) may change an article; its author may too', async () => {
    query.mockResolvedValue({ rows: [{ id: K1, name: 'VPN', author_id: USER, url_part: 'a/b' }] })
    expect((await seeItems(endUser, 'kb_article', [K1])).get(K1)?.canEdit).toBe(true)
    query.mockResolvedValue({ rows: [{ id: K1, name: 'VPN', author_id: null, url_part: 'a/b' }] })
    expect((await seeItems(viewer({ ticketAccess: 'all', permissions: ['kb:write'] }), 'kb_article', [K1])).get(K1)?.canEdit).toBe(true)
    expect((await seeItems(tech, 'kb_article', [K1])).get(K1)?.canEdit).toBe(false)
  })

  it('documents are staff only, as their pages are, then folder access applies', async () => {
    expect((await seeItems(endUser, 'document', [A1])).size).toBe(0)
    expect(query).not.toHaveBeenCalled()
    await seeItems(tech, 'document', [A1])
    const [sql, params] = query.mock.calls[0]
    expect(String(sql)).toContain('folder_permissions')
    expect(params).toContainEqual(['member'])
  })

  it('tickets apply the viewer\'s ticket access filter', async () => {
    ticketFilter.mockResolvedValueOnce({ clause: 'AND t.created_by = $3', params: [USER] })
    await seeItems(endUser, 'ticket', [A1])
    expect(ticketFilter).toHaveBeenCalledWith(USER, ORG, 't', 3)
    expect(String(query.mock.calls[0][0])).toContain('AND t.created_by = $3')
  })

  it('a removed item is listed but not opened', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: A1, name: 'old', former: true }] })
    expect((await seeItems(tech, 'asset', [A1])).get(A1)).toMatchObject({ former: true, url: null })
  })

  it('applications are changed only by admins', async () => {
    query.mockResolvedValue({ rows: [{ id: A1, name: 'CRM' }] })
    expect((await seeItems(tech, 'application', [A1])).get(A1)?.canEdit).toBe(false)
    expect((await seeItems(viewer({ adminAccess: true }), 'application', [A1])).get(A1)?.canEdit).toBe(true)
  })
})

describe('countRelatedItems (Used on)', () => {
  it('counts distinct items of every type and skips People-section roles only where they live', async () => {
    await countRelatedItems({ orgId: ORG, itemType: 'credential', itemIds: [C1] })
    expect(query.mock.calls[0][1][3]).toEqual([])
    await countRelatedItems({ orgId: ORG, itemType: 'asset', itemIds: [A1] })
    expect(query.mock.calls[1][1][3]).toEqual([...PEOPLE_ROLES])
    expect(String(query.mock.calls[1][0])).toContain('count(DISTINCT (other_type, other_id))')
  })

  it('leaves out people roles the organization does not track, as the panel does', async () => {
    await countRelatedItems({ orgId: ORG, itemType: 'credential', itemIds: [C1] })
    const sql = String(query.mock.calls[0][0])
    expect(sql).toContain('FROM organizations WHERE id = $1')
    expect(sql).toContain("org.settings -> 'people_roles_tracked'")
  })
})

describe('link roles', () => {
  it('offers people roles that fit, login kinds for credentials, runs on for assets', () => {
    expect(linkRolesFor('kb_article', 'contact')).toEqual(['owner', 'sme'])
    expect(linkRolesFor('asset', 'credential')).toEqual(['admin_login', 'service_account'])
    expect(linkRolesFor('asset', 'service')).toEqual(['runs_on'])
    expect(linkRolesFor('application', 'asset')).toEqual(['runs_on'])
    expect(linkRolesFor('document', 'domain')).toEqual([])
    expect(linkRolesFor('service', 'contact')).toEqual(['owner', 'sme'])
    expect(linkRolesFor('contact', 'license')).toEqual(['license_holder'])
  })

  it('offers only the people roles the organization tracks', () => {
    expect(linkRolesFor('kb_article', 'contact', ['owner', 'license_holder'])).toEqual(['owner'])
    expect(linkRolesFor('contact', 'location', ['license_holder'])).toEqual([])
    expect(linkRolesFor('asset', 'credential', [])).toEqual(['admin_login', 'service_account'])
  })

  it('labels fixed roles and makes stored free text readable', () => {
    expect(linkRoleLabel('sme')).toBe('Subject matter expert')
    expect(linkRoleLabel('admin_login')).toBe('Admin login')
    expect(linkRoleLabel('usage_type')).toBe('Usage type')
    expect(linkRoleLabel(null)).toBeNull()
  })
})

describe('device licenses (migration 113)', () => {
  it('joins only an asset and a license, and is labelled', async () => {
    const { assertRoleFits, isShownInPeople, rolesShownOutsideRelated } = await import('./item-types')
    expect(() => assertRoleFits('device_license', 'asset', 'license')).not.toThrow()
    expect(() => assertRoleFits('device_license', 'license', 'asset')).not.toThrow()
    expect(() => assertRoleFits('device_license', 'contact', 'license')).toThrow(/asset to a license/)
    expect(() => assertRoleFits('device_license', 'asset', 'service')).toThrow(/asset to a license/)
    expect(linkRoleLabel('device_license')).toBe('Device license')
    // Shown on the license's Devices panel, and in the asset's Related.
    expect(isShownInPeople('license', 'device_license')).toBe(true)
    expect(isShownInPeople('asset', 'device_license')).toBe(false)
    expect(rolesShownOutsideRelated('license')).toContain('device_license')
    expect(rolesShownOutsideRelated('asset')).not.toContain('device_license')
  })
})
