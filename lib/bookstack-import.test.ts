import { describe, expect, it } from 'vitest'
import {
  claimSlug, collectImageUrls, normalizeBaseUrl, pageContainerKey, planStructure,
  rewriteContent, shouldUpdate, slugify, tagsFrom,
} from './bookstack-import'
import { sniffImageType } from './bookstack-import-db'

const BASE = 'https://docs.example.com'

describe('planStructure', () => {
  const shelves = [
    { id: 2, name: 'Clients', books: [10, 11] },
    { id: 1, name: 'Admin', books: [11] },
  ]
  const books = [
    { id: 10, name: 'Client A', slug: 'client-a' },
    { id: 11, name: 'Servers', slug: 'servers' },
    { id: 12, name: 'Loose notes', slug: 'loose-notes' },
  ]
  const chapters = [{ id: 5, book_id: 10, name: 'Network', slug: 'network' }, { id: 6, book_id: 99, name: 'Orphan', slug: 'orphan' }]
  const plan = planStructure(shelves, books, chapters)
  const byKey = new Map(plan.nodes.map((n) => [n.key, n]))

  it('maps shelf > book > chapter onto three category levels', () => {
    expect(byKey.get('shelf:2')?.parentKey).toBeNull()
    expect(byKey.get('book:10')?.parentKey).toBe('shelf:2')
    expect(byKey.get('chapter:5')?.parentKey).toBe('book:10')
  })

  it('puts a book on no shelf at the top level', () => {
    expect(byKey.get('book:12')?.parentKey).toBeNull()
  })

  it('puts a book on several shelves under the first by name and reports it', () => {
    expect(byKey.get('book:11')?.parentKey).toBe('shelf:1')
    expect(plan.multiShelfBooks).toEqual([{ book: 'Servers', shelves: ['Admin', 'Clients'] }])
  })

  it('skips chapters whose book is unknown', () => {
    expect(byKey.has('chapter:6')).toBe(false)
  })

  it('always lists a parent before its children', () => {
    const seen = new Set<string>()
    for (const n of plan.nodes) {
      if (n.parentKey) expect(seen.has(n.parentKey)).toBe(true)
      seen.add(n.key)
    }
  })
})

describe('pageContainerKey', () => {
  it('uses the chapter when there is one, else the book', () => {
    expect(pageContainerKey({ book_id: 3, chapter_id: 7 })).toBe('chapter:7')
    expect(pageContainerKey({ book_id: 3, chapter_id: 0 })).toBe('book:3')
  })
})

describe('tags, slugs and addresses', () => {
  it('turns BookStack tags into Aegis tags without duplicates', () => {
    expect(tagsFrom([{ name: 'os', value: 'linux' }, { name: 'backup' }, { name: 'backup', value: '' }, { name: ' ' }]))
      .toEqual(['os: linux', 'backup'])
  })
  it('slugifies and keeps slugs unique', () => {
    expect(slugify('Café Wi-Fi Set-up!')).toBe('cafe-wi-fi-set-up')
    expect(slugify('***')).toBe('article')
    const taken = new Set(['vpn'])
    expect(claimSlug('vpn', taken)).toBe('vpn-2')
    expect(claimSlug('vpn', taken)).toBe('vpn-3')
  })
  it('normalizes the base address', () => {
    expect(normalizeBaseUrl(' https://docs.example.com/wiki/ ')).toBe('https://docs.example.com/wiki')
  })
})

describe('collectImageUrls', () => {
  it('finds absolute and root-relative images on this BookStack only', () => {
    const html = `<img src="${BASE}/uploads/images/gallery/2019-08/scaled-1680-/a.png">
      <a href="/uploads/images/gallery/2019-08/b.jpg?x=1&amp;y=2">b</a>
      <img src="https://elsewhere.com/uploads/images/c.png">`
    expect(collectImageUrls(html, BASE).sort()).toEqual([
      `${BASE}/uploads/images/gallery/2019-08/b.jpg?x=1&y=2`,
      `${BASE}/uploads/images/gallery/2019-08/scaled-1680-/a.png`,
    ])
  })
  it('finds Markdown images', () => {
    expect(collectImageUrls(`![x](${BASE}/uploads/images/gallery/m.png)`, BASE)).toEqual([`${BASE}/uploads/images/gallery/m.png`])
  })
})

describe('rewriteContent', () => {
  const ctx = {
    baseUrl: BASE,
    images: new Map([[`${BASE}/uploads/images/gallery/a.png`, '/api/v1/kb/images/1']]),
    pagesBySlug: new Map([['client-a/vpn', '/portal/kb/client-a/vpn']]),
    pagesById: new Map([[42, '/portal/kb/servers/backup']]),
  }
  it('points images and page links at their Aegis copies', () => {
    const html = `<img src="${BASE}/uploads/images/gallery/a.png"><img src="/uploads/images/gallery/a.png">
      <a href="${BASE}/books/client-a/page/vpn#bkmrk-x">VPN</a><a href="${BASE}/link/42">Backup</a>`
    const out = rewriteContent(html, ctx)
    expect(out.content).toContain('<img src="/api/v1/kb/images/1"><img src="/api/v1/kb/images/1">')
    expect(out.content).toContain('href="/portal/kb/client-a/vpn#bkmrk-x"')
    expect(out.content).toContain('href="/portal/kb/servers/backup"')
    expect(out.unresolvedLinks).toEqual([])
  })
  it('leaves links to pages that were not imported and reports them', () => {
    const out = rewriteContent(`<a href="${BASE}/books/other/page/gone">x</a>`, ctx)
    expect(out.content).toContain(`${BASE}/books/other/page/gone`)
    expect(out.unresolvedLinks).toEqual([`${BASE}/books/other/page/gone`])
  })
})

describe('shouldUpdate', () => {
  const importedAt = '2026-12-01T10:00:00Z'
  it('leaves pages that did not change in BookStack', () => {
    expect(shouldUpdate({ sourceUpdatedAt: '2026-11-01T00:00:00Z', lastSourceUpdatedAt: '2026-11-01T00:00:00Z', articleUpdatedAt: importedAt, importedAt })).toBe('unchanged')
  })
  it('updates pages that changed in BookStack and not here', () => {
    expect(shouldUpdate({ sourceUpdatedAt: '2026-12-05T00:00:00Z', lastSourceUpdatedAt: '2026-11-01T00:00:00Z', articleUpdatedAt: importedAt, importedAt })).toBe('update')
  })
  it('never overwrites an article edited here since the import', () => {
    expect(shouldUpdate({ sourceUpdatedAt: '2026-12-05T00:00:00Z', lastSourceUpdatedAt: '2026-11-01T00:00:00Z', articleUpdatedAt: '2026-12-02T00:00:00Z', importedAt })).toBe('edited-here')
  })
})

describe('sniffImageType', () => {
  it('recognises real images and refuses SVG and other files', () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)])
    expect(sniffImageType(png)).toBe('image/png')
    expect(sniffImageType(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]))).toBe('image/jpeg')
    expect(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull()
    expect(sniffImageType(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull()
  })
})
