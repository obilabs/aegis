import { describe, expect, it, vi, beforeEach } from 'vitest'

const { query, client } = vi.hoisted(() => ({
  query: vi.fn(),
  client: { query: vi.fn(), release: vi.fn() },
}))
vi.mock('@/lib/db', () => ({ pool: { query, connect: async () => client } }))

import {
  ITEM_TYPES,
  PEOPLE_ROLES,
  PEOPLE_ROLE_ITEM_TYPES,
  PeopleRoleError,
  addLink,
  addPerson,
  assertRoleFits,
  listPeople,
  peopleRolesFor,
  removePerson,
  canonicalPair,
  countLinkedItems,
  isItemType,
  listLinks,
  normalizeRole,
  removeAllLinksOf,
  removeLinks,
  serviceOwnerUserId,
} from './item-links'

const ORG = '00000000-0000-4000-8000-000000000001'
const LOW = '11111111-1111-4111-8111-111111111111'
const HIGH = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const USER = '22222222-2222-4222-8222-222222222222'

const CONTACT = '33333333-3333-4333-8333-333333333333'
const OTHER_CONTACT = '44444444-4444-4444-8444-444444444444'

beforeEach(() => {
  query.mockReset()
  query.mockResolvedValue({ rows: [], rowCount: 0 })
  client.query.mockReset()
  client.query.mockResolvedValue({ rows: [], rowCount: 0 })
  client.release.mockReset()
})

/** The newest migration that redefines a constraint or function, as text. */
async function latestMigrationWith(marker: string): Promise<string> {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { join } = await import('node:path')
  const dir = join(__dirname, '..', 'database', 'migrations')
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort().reverse()
  for (const f of files) {
    const sql = readFileSync(join(dir, f), 'utf8')
    if (sql.includes(marker)) return sql
  }
  throw new Error(`no migration contains ${marker}`)
}

describe('item types', () => {
  it('matches the CHECK constraint in the newest migration that sets it (110)', async () => {
    const sql = await latestMigrationWith('item_links_a_type_check CHECK')
    const check = sql.match(/item_links_a_type_check CHECK \(a_type IN \(([\s\S]*?)\)\)/)
    expect(check).not.toBeNull()
    const inSql = [...check![1].matchAll(/'([a-z_]+)'/g)].map(m => m[1])
    expect([...inSql].sort()).toEqual([...ITEM_TYPES].sort())
  })

  it('accepts only listed types', () => {
    expect(isItemType('asset')).toBe(true)
    expect(isItemType('vendor')).toBe(false)
    expect(isItemType(undefined)).toBe(false)
  })
})

describe('canonicalPair', () => {
  it('orders by type first, whichever side is given first', () => {
    const cred = { type: 'credential' as const, id: LOW }
    const asset = { type: 'asset' as const, id: HIGH }
    expect(canonicalPair(cred, asset)).toEqual({ a: asset, b: cred })
    expect(canonicalPair(asset, cred)).toEqual({ a: asset, b: cred })
  })

  it('gives every pair of types one order, the byte-wise one the database CHECK uses', () => {
    for (const x of ITEM_TYPES) {
      for (const y of ITEM_TYPES) {
        if (x === y) continue
        const { a } = canonicalPair({ type: x, id: LOW }, { type: y, id: HIGH })
        expect(a.type).toBe(Buffer.compare(Buffer.from(x), Buffer.from(y)) < 0 ? x : y)
      }
    }
  })

  it('orders two items of the same type by id, case-insensitively', () => {
    const x = { type: 'ticket' as const, id: HIGH.toUpperCase() }
    const y = { type: 'ticket' as const, id: LOW }
    const { a, b } = canonicalPair(x, y)
    expect(a.id).toBe(LOW)
    expect(b.id).toBe(HIGH)
  })

  it('refuses a self link, an unknown type and a non-uuid id', () => {
    expect(() => canonicalPair({ type: 'asset', id: LOW }, { type: 'asset', id: LOW.toUpperCase() }))
      .toThrow(/itself/)
    expect(() => canonicalPair({ type: 'vendor' as any, id: LOW }, { type: 'asset', id: HIGH }))
      .toThrow(/Unknown item type/)
    expect(() => canonicalPair({ type: 'asset', id: 'not-a-uuid' }, { type: 'ticket', id: HIGH }))
      .toThrow(/Invalid asset id/)
  })
})

describe('normalizeRole', () => {
  it('trims, and treats empty as no role', () => {
    expect(normalizeRole('  admin_login ')).toBe('admin_login')
    expect(normalizeRole('   ')).toBeNull()
    expect(normalizeRole(undefined)).toBeNull()
    expect(normalizeRole(null)).toBeNull()
  })

  it('refuses a role longer than the column allows', () => {
    expect(() => normalizeRole('x'.repeat(51))).toThrow(/longer than 50/)
    expect(normalizeRole('x'.repeat(50))).toHaveLength(50)
  })
})

describe('addLink', () => {
  it('writes the pair in canonical order with the role, and hands the actor to the audit trigger', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: 'link-1' }], rowCount: 1 })
    const id = await addLink({
      orgId: ORG,
      from: { type: 'ticket', id: LOW },
      to: { type: 'kb_article', id: HIGH },
      role: ' reference ',
      actor: { userId: USER, ip: '203.0.113.1' },
    })
    expect(id).toBe('link-1')
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain("set_config('aegis.actor_user_id'")
    expect(sql).toContain('ON CONFLICT DO NOTHING')
    expect(params).toEqual([
      USER, '203.0.113.1', ORG, 'kb_article', HIGH, 'ticket', LOW, 'reference', null, USER, false, '',
    ])
  })

  it('hands a reason to the audit trigger, and clears it when there is none (migration 112)', async () => {
    await addLink({
      orgId: ORG, from: { type: 'contact', id: LOW }, to: { type: 'license', id: HIGH }, role: 'license_holder',
      actor: { userId: USER, reason: ' given for request #7 ' },
    })
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain("set_config('aegis.actor_reason', $12::text, true)")
    expect(params[11]).toBe('given for request #7')
    await removeLinks({ orgId: ORG, from: { type: 'contact', id: LOW }, to: { type: 'license', id: HIGH } })
    expect(query.mock.calls[1][0]).toContain("set_config('aegis.actor_reason', $10::text, true)")
    expect(query.mock.calls[1][1][9]).toBe('')
  })

  it('returns null when the link already existed, and passes onePerPair through', async () => {
    const id = await addLink({
      orgId: ORG, from: { type: 'asset', id: LOW }, to: { type: 'ticket', id: HIGH }, onePerPair: true,
    })
    expect(id).toBeNull()
    const params = query.mock.calls[0][1]
    expect(params[0]).toBe('') // no actor: the trigger records it as the system
    expect(params[7]).toBeNull() // no role
    expect(params[9]).toBeNull() // no created_by
    expect(params[10]).toBe(true)
  })

  it('does not pass a non-uuid actor id on', async () => {
    await addLink({
      orgId: ORG, from: { type: 'asset', id: LOW }, to: { type: 'ticket', id: HIGH },
      actor: { userId: 'user-abc' },
    })
    const params = query.mock.calls[0][1]
    expect(params[0]).toBe('')
    expect(params[9]).toBeNull()
  })
})

describe('removeLinks', () => {
  it('removes every role when no role is given', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 2 })
    const n = await removeLinks({ orgId: ORG, from: { type: 'ticket', id: LOW }, to: { type: 'asset', id: HIGH } })
    expect(n).toBe(2)
    const params = query.mock.calls[0][1]
    expect(params.slice(2)).toEqual([ORG, 'asset', HIGH, 'ticket', LOW, true, null, ''])
  })

  it('removes only the given role, null meaning the link without one', async () => {
    await removeLinks({ orgId: ORG, from: { type: 'asset', id: HIGH }, to: { type: 'ticket', id: LOW }, role: 'primary' })
    expect(query.mock.calls[0][1].slice(7, 9)).toEqual([false, 'primary'])
    await removeLinks({ orgId: ORG, from: { type: 'asset', id: HIGH }, to: { type: 'ticket', id: LOW }, role: null })
    expect(query.mock.calls[1][1].slice(7, 9)).toEqual([false, null])
  })
})

describe('listLinks', () => {
  it('returns the other end of each link, whichever side it is stored on', async () => {
    const at = new Date('2026-12-10T10:00:00Z')
    query.mockResolvedValueOnce({
      rows: [
        { id: 'l1', other_type: 'asset', other_id: LOW, role: 'primary', note: 'n', created_by: USER, created_at: at },
        { id: 'l2', other_type: 'kb_article', other_id: HIGH, role: null, note: null, created_by: null, created_at: at },
      ],
      rowCount: 2,
    })
    const links = await listLinks({ orgId: ORG, item: { type: 'ticket', id: LOW } })
    expect(links).toEqual([
      { id: 'l1', other: { type: 'asset', id: LOW }, role: 'primary', note: 'n', createdBy: USER, createdAt: at },
      { id: 'l2', other: { type: 'kb_article', id: HIGH }, role: null, note: null, createdBy: null, createdAt: at },
    ])
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain('a_type = $2 AND a_id = $3')
    expect(sql).toContain('b_type = $2 AND b_id = $3')
    expect(params).toEqual([ORG, 'ticket', LOW, null])
  })

  it('filters by the other type when asked, and refuses an unknown one', async () => {
    await listLinks({ orgId: ORG, item: { type: 'ticket', id: LOW }, otherType: 'document' })
    expect(query.mock.calls[0][1][3]).toBe('document')
    await expect(listLinks({ orgId: ORG, item: { type: 'ticket', id: LOW }, otherType: 'vendor' as any }))
      .rejects.toThrow(/Unknown item type/)
  })
})

describe('countLinkedItems', () => {
  it('maps item id to count and skips the query for no items', async () => {
    expect((await countLinkedItems({ orgId: ORG, itemType: 'credential', itemIds: [], otherType: 'asset' })).size).toBe(0)
    expect(query).not.toHaveBeenCalled()

    query.mockResolvedValueOnce({ rows: [{ item_id: LOW, n: 3 }], rowCount: 1 })
    const counts = await countLinkedItems({ orgId: ORG, itemType: 'credential', itemIds: [LOW, HIGH], otherType: 'asset' })
    expect(counts.get(LOW)).toBe(3)
    expect(counts.get(HIGH)).toBeUndefined()
  })
})

describe('removeAllLinksOf', () => {
  it('removes links on both sides, on the caller\'s client', async () => {
    const client = { query: vi.fn(async () => ({ rowCount: 4 })) }
    expect(await removeAllLinksOf(client, 'contact', [LOW])).toBe(4)
    expect(client.query).toHaveBeenCalledWith(expect.stringContaining('OR (b_type = $1'), ['contact', [LOW]])
    expect(query).not.toHaveBeenCalled()
  })
})

describe('people roles', () => {
  it('fit the same item types as item_link_people_role_types() in the newest migration (111)', async () => {
    const sql = await latestMigrationWith('item_link_people_role_types(p_role text)')
    const inSql = Object.fromEntries(
      [...sql.matchAll(/WHEN '([a-z_]+)' THEN ARRAY\[([^\]]*)\]/g)].map(m => [
        m[1], [...m[2].matchAll(/'([a-z_]+)'/g)].map(x => x[1]).sort(),
      ]),
    )
    expect(Object.keys(inSql).sort()).toEqual([...PEOPLE_ROLES].sort())
    for (const role of PEOPLE_ROLES) expect(inSql[role]).toEqual([...PEOPLE_ROLE_ITEM_TYPES[role]].sort())
  })

  it('lists the roles an item type can have', () => {
    expect(peopleRolesFor('asset')).toEqual(['owner', 'sme'])
    expect(peopleRolesFor('application')).toEqual(['owner', 'sme'])
    expect(peopleRolesFor('service')).toEqual(['owner', 'sme', 'service_owner'])
    expect(peopleRolesFor('license')).toEqual(['license_holder'])
    expect(peopleRolesFor('location')).toEqual(['site_contact'])
    expect(peopleRolesFor('company')).toEqual(['vendor_contact'])
    expect(peopleRolesFor('catalog_item')).toEqual(['catalog_item_owner'])
    expect(peopleRolesFor('ticket')).toEqual([])
  })

  it('refuses a people role on a pair it does not fit, and leaves other roles free text', () => {
    expect(() => assertRoleFits('owner', 'asset', 'contact')).not.toThrow()
    expect(() => assertRoleFits('site_contact', 'contact', 'location')).not.toThrow()
    expect(() => assertRoleFits('owner', 'contact', 'ticket')).toThrow(/owner role/)
    expect(() => assertRoleFits('sme', 'asset', 'application')).toThrow()
    expect(() => assertRoleFits('vendor_contact', 'asset', 'contact')).toThrow()
    expect(() => assertRoleFits('caused_by', 'asset', 'ticket')).not.toThrow()
    expect(() => assertRoleFits(null, 'asset', 'ticket')).not.toThrow()
  })

  it('addLink refuses a misplaced people role before touching the database', async () => {
    await expect(addLink({
      orgId: ORG, from: { type: 'ticket', id: LOW }, to: { type: 'contact', id: CONTACT }, role: 'owner',
    })).rejects.toThrow(/owner role/)
    expect(query).not.toHaveBeenCalled()
  })

  it('lists people with departed contacts marked former', async () => {
    query.mockResolvedValueOnce({
      rows: [
        { id: 'l1', role: 'owner', contact_id: CONTACT, name: 'Ada Lovelace', email: 'ada@x.example', company_name: null, former: false },
        { id: 'l2', role: 'sme', contact_id: OTHER_CONTACT, name: null, email: 'gone@x.example', company_name: 'Vendor', former: true },
      ],
      rowCount: 2,
    })
    const people = await listPeople({ orgId: ORG, item: { type: 'asset', id: LOW } })
    expect(people).toEqual([
      { linkId: 'l1', role: 'owner', contactId: CONTACT, name: 'Ada Lovelace', email: 'ada@x.example', companyName: null, former: false },
      { linkId: 'l2', role: 'sme', contactId: OTHER_CONTACT, name: 'gone@x.example', email: 'gone@x.example', companyName: 'Vendor', former: true },
    ])
    const [sql, params] = query.mock.calls[0]
    expect(sql).not.toContain('is_deleted = false') // departed people stay listed
    expect(params).toEqual([ORG, 'asset', LOW, [...PEOPLE_ROLES]])
  })

  it('adds a role the item can have, and refuses one it cannot', async () => {
    query.mockResolvedValueOnce({ rows: [{ settings: {} }], rowCount: 1 }) // every role tracked
    query.mockResolvedValueOnce({ rows: [{ id: 'new' }], rowCount: 1 })
    expect(await addPerson({ orgId: ORG, item: { type: 'asset', id: LOW }, contactId: CONTACT, role: 'sme' })).toBe(true)
    expect(String(query.mock.calls[0][0])).toContain('FROM organizations')
    expect(query.mock.calls[1][1].slice(3, 8)).toEqual(['asset', LOW, 'contact', CONTACT, 'sme'])

    await expect(addPerson({ orgId: ORG, item: { type: 'asset', id: LOW }, contactId: CONTACT, role: 'site_contact' }))
      .rejects.toBeInstanceOf(PeopleRoleError)
    await expect(addPerson({ orgId: ORG, item: { type: 'asset', id: LOW }, contactId: CONTACT, role: 'boss' }))
      .rejects.toThrow(/Unknown role/)
  })

  it('replaces the service owner in one transaction', async () => {
    client.query.mockImplementation(async (sql: string) => {
      if (sql.includes('JOIN contacts c')) {
        return { rows: [{ id: 'old', role: 'service_owner', contact_id: OTHER_CONTACT, name: 'Old', email: null, company_name: null, former: false }], rowCount: 1 }
      }
      if (sql.includes('INSERT INTO item_links')) return { rows: [{ id: 'new' }], rowCount: 1 }
      return { rows: [], rowCount: 1 }
    })
    const added = await addPerson({
      orgId: ORG, item: { type: 'service', id: LOW }, contactId: CONTACT, role: 'service_owner',
    })
    expect(added).toBe(true)
    const sqls = client.query.mock.calls.map(c => String(c[0]).trim().split(/\s+/).slice(0, 3).join(' '))
    expect(sqls[0]).toBe('BEGIN')
    expect(client.query.mock.calls.some(c => String(c[0]).includes('DELETE FROM item_links')
      && (c[1] as unknown[]).includes(OTHER_CONTACT))).toBe(true)
    expect(client.query.mock.calls.some(c => String(c[0]).includes('INSERT INTO item_links')
      && (c[1] as unknown[]).includes(CONTACT))).toBe(true)
    expect(sqls[sqls.length - 1]).toBe('COMMIT')
    expect(client.release).toHaveBeenCalled()
    expect(query).not.toHaveBeenCalled()
  })

  it('removes a role and says whether anything was removed', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 }) // settings: every role tracked
    query.mockResolvedValueOnce({ rows: [], rowCount: 1 })
    expect(await removePerson({ orgId: ORG, item: { type: 'location', id: LOW }, contactId: CONTACT, role: 'site_contact' })).toBe(true)
    expect(query.mock.calls[1][1].slice(2)).toEqual([ORG, 'contact', CONTACT, 'location', LOW, false, 'site_contact', ''])
    expect(await removePerson({ orgId: ORG, item: { type: 'location', id: LOW }, contactId: CONTACT, role: 'site_contact' })).toBe(false)
  })

  it('refuses to give or take away a role that is turned off, and changes no link', async () => {
    const off = { rows: [{ settings: { people_roles_tracked: ['owner', 'service_owner'] } }], rowCount: 1 }
    query.mockResolvedValue(off)
    await expect(addPerson({ orgId: ORG, item: { type: 'asset', id: LOW }, contactId: CONTACT, role: 'sme' }))
      .rejects.toThrow('The Subject matter expert role is turned off in Settings > People roles')
    await expect(removePerson({ orgId: ORG, item: { type: 'location', id: LOW }, contactId: CONTACT, role: 'site_contact' }))
      .rejects.toBeInstanceOf(PeopleRoleError)
    expect(query.mock.calls.every(c => !/INSERT|DELETE/.test(String(c[0])))).toBe(true)

    // A role one person holds at a time is checked inside its transaction, which is rolled back.
    client.query.mockImplementation(async (sql: string) =>
      sql.includes('FROM organizations')
        ? { rows: [{ settings: { people_roles_tracked: [] } }], rowCount: 1 }
        : { rows: [], rowCount: 0 })
    await expect(addPerson({ orgId: ORG, item: { type: 'service', id: LOW }, contactId: CONTACT, role: 'service_owner' }))
      .rejects.toThrow(/Service owner role is turned off/)
    const sqls = client.query.mock.calls.map(c => String(c[0]))
    expect(sqls.some(q => /INSERT|DELETE/.test(q))).toBe(false)
    expect(sqls[sqls.length - 1]).toBe('ROLLBACK')
  })

  it('lists only tracked roles, reading the setting in the same query', async () => {
    await listPeople({ orgId: ORG, item: { type: 'service', id: LOW } })
    const sql = String(query.mock.calls[0][0])
    expect(sql).toContain('JOIN organizations org ON org.id = $1')
    expect(sql).toContain("org.settings -> 'people_roles_tracked'")
  })

  it('resolves the service owner to a user account', async () => {
    query.mockResolvedValueOnce({ rows: [{ id: USER }], rowCount: 1 })
    expect(await serviceOwnerUserId(ORG, LOW)).toBe(USER)
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain("il.role = 'service_owner'")
    expect(sql).toContain('u.contact_id = il.a_id')
    expect(params).toEqual([ORG, LOW])
    expect(await serviceOwnerUserId(ORG, LOW)).toBeNull()
    expect(await serviceOwnerUserId(ORG, 'not-a-uuid')).toBeNull()
  })
})
