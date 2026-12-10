import { describe, expect, it, vi, beforeEach } from 'vitest'

const { query } = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('@/lib/db', () => ({ pool: { query } }))

import {
  ITEM_TYPES,
  addLink,
  canonicalPair,
  countLinkedItems,
  isItemType,
  listLinks,
  normalizeRole,
  removeAllLinksOf,
  removeLinks,
} from './item-links'

const ORG = '00000000-0000-4000-8000-000000000001'
const LOW = '11111111-1111-4111-8111-111111111111'
const HIGH = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const USER = '22222222-2222-4222-8222-222222222222'

beforeEach(() => {
  query.mockReset()
  query.mockResolvedValue({ rows: [], rowCount: 0 })
})

describe('item types', () => {
  it('matches the CHECK constraint in migration 107', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const sql = readFileSync(join(__dirname, '..', 'database', 'migrations', '107_item_links.sql'), 'utf8')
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
      USER, '203.0.113.1', ORG, 'kb_article', HIGH, 'ticket', LOW, 'reference', null, USER, false,
    ])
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
    expect(params.slice(2)).toEqual([ORG, 'asset', HIGH, 'ticket', LOW, true, null])
  })

  it('removes only the given role, null meaning the link without one', async () => {
    await removeLinks({ orgId: ORG, from: { type: 'asset', id: HIGH }, to: { type: 'ticket', id: LOW }, role: 'primary' })
    expect(query.mock.calls[0][1].slice(7)).toEqual([false, 'primary'])
    await removeLinks({ orgId: ORG, from: { type: 'asset', id: HIGH }, to: { type: 'ticket', id: LOW }, role: null })
    expect(query.mock.calls[1][1].slice(7)).toEqual([false, null])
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
