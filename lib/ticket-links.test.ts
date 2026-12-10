import { describe, expect, it, vi, beforeEach } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const { query } = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('@/lib/db', () => ({ pool: { query } }))

import { MTP_RELATED_ASSETS_MAX, fetchMtpRelatedAssets, fetchTicketAssets } from './ticket-links'

const ORG = '00000000-0000-4000-8000-000000000001'
const TICKET = '33333333-3333-4333-8333-333333333333'

function assetId(n: number): string {
  return `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`
}

/** listLinks rows (newest first), as the item_links query returns them. */
function linkRows(ids: string[], role: string | null = null) {
  return ids.map((id, i) => ({
    id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(i).padStart(12, '0')}`,
    other_type: 'asset',
    other_id: id,
    role,
    note: null,
    created_by: null,
    created_at: new Date(Date.UTC(2026, 0, 31 - i)),
  }))
}

beforeEach(() => {
  query.mockReset()
})

describe('fetchMtpRelatedAssets (MTP ticket detail related_assets — wire contract)', () => {
  it('returns exactly { name, warranty_expire, is_important } in that order', async () => {
    query
      .mockResolvedValueOnce({ rows: linkRows([assetId(1), assetId(2)]), rowCount: 2 })
      .mockResolvedValueOnce({
        rows: [
          // Extra columns from the query must not leak into the response.
          { id: assetId(2), name: 'laptop-02', warranty_expire: null, is_important: false, serial: 'X' },
          { id: assetId(1), name: 'srv-01', warranty_expire: new Date('2027-03-15T00:00:00.000Z'), is_important: true },
        ],
        rowCount: 2,
      })

    const out = await fetchMtpRelatedAssets(ORG, TICKET)

    // Byte-for-byte: field names, field order, value formats.
    expect(JSON.stringify(out)).toBe(
      '[{"name":"srv-01","warranty_expire":"2027-03-15","is_important":true},' +
        '{"name":"laptop-02","warranty_expire":null,"is_important":false}]',
    )
    for (const entry of out) expect(Object.keys(entry)).toEqual(['name', 'warranty_expire', 'is_important'])
  })

  it('reads the links through item_links and the assets scoped to the organization', async () => {
    query
      .mockResolvedValueOnce({ rows: linkRows([assetId(1)]), rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
    await fetchMtpRelatedAssets(ORG, TICKET)

    const [linksSql, linksParams] = query.mock.calls[0]
    expect(linksSql).toMatch(/FROM item_links/)
    expect(linksParams).toEqual([ORG, 'ticket', TICKET, 'asset'])

    const [assetSql, assetParams] = query.mock.calls[1]
    expect(assetSql).toMatch(/FROM assets a/)
    expect(assetSql).toMatch(/a\.organization_id = \$2/)
    expect(assetParams).toEqual([[assetId(1)], ORG])
    expect(assetSql).not.toMatch(/asset_tickets/)
  })

  it('caps at 10, newest link first, skipping assets that are gone and repeated links', async () => {
    const ids = Array.from({ length: 13 }, (_, i) => assetId(i + 1))
    // Asset 3 is linked twice (two roles); asset 5 no longer exists.
    const links = linkRows([...ids.slice(0, 3), ids[2], ...ids.slice(3)])
    query
      .mockResolvedValueOnce({ rows: links, rowCount: links.length })
      .mockResolvedValueOnce({
        rows: ids
          .filter((_, i) => i !== 4)
          .reverse()
          .map((id, i) => ({ id, name: `asset-${id.slice(-2)}`, warranty_expire: null, is_important: i % 2 === 0 })),
        rowCount: 12,
      })

    const out = await fetchMtpRelatedAssets(ORG, TICKET)
    expect(MTP_RELATED_ASSETS_MAX).toBe(10)
    expect(out).toHaveLength(10)
    expect(out.map(a => a.name)).toEqual([
      'asset-01', 'asset-02', 'asset-03', 'asset-04', 'asset-06',
      'asset-07', 'asset-08', 'asset-09', 'asset-10', 'asset-11',
    ])
  })

  it('does not query assets when the ticket has no asset links', async () => {
    query.mockResolvedValueOnce({ rows: [], rowCount: 0 })
    expect(await fetchMtpRelatedAssets(ORG, TICKET)).toEqual([])
    expect(query).toHaveBeenCalledTimes(1)
  })
})

describe('fetchTicketAssets (ticket page linked assets)', () => {
  it('keeps the fields the ticket page reads, primary first then by name', async () => {
    query
      .mockResolvedValueOnce({
        rows: [...linkRows([assetId(1)]), ...linkRows([assetId(2)], 'primary').map(r => ({ ...r, id: r.id.replace('b', 'c') }))],
        rowCount: 2,
      })
      .mockResolvedValueOnce({
        rows: [
          { id: assetId(1), name: 'b-asset', asset_tag: 'T1', status: 'active', type_name: 'Server' },
          { id: assetId(2), name: 'z-asset', asset_tag: 'T2', status: 'active', type_name: 'Laptop' },
        ],
        rowCount: 2,
      })
    const out = await fetchTicketAssets(ORG, TICKET)
    expect(out.map(a => a.name)).toEqual(['z-asset', 'b-asset'])
    for (const a of out) {
      expect(a).toEqual(expect.objectContaining({
        id: expect.any(String), name: expect.any(String), asset_tag: expect.any(String),
        status: expect.any(String), type_name: expect.any(String),
      }))
    }
  })
})

describe('asset_tickets is gone (migration 108)', () => {
  it('no application code reads or writes it', () => {
    const root = join(__dirname, '..')
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name.startsWith('.')) continue
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (/\.(ts|tsx|mjs|js)$/.test(name) && !name.endsWith('.test.ts')) {
          if (/\basset_tickets\b/.test(readFileSync(p, 'utf8'))) hits.push(p)
        }
      }
    }
    for (const dir of ['app', 'lib', 'components', 'scripts']) walk(join(root, dir))
    expect(hits).toEqual([])
  })

  it('the MTP ticket detail takes related_assets from fetchMtpRelatedAssets', () => {
    const route = readFileSync(join(__dirname, '..', 'app', 'api', 'v1', 'mtp', 'tickets', '[id]', 'route.ts'), 'utf8')
    expect(route).toMatch(/const related_assets = await fetchMtpRelatedAssets\(orgId, id\)/)
  })
})
