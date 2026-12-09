import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: {} }))

import { GUIDE_SECTIONS, SYSTEM_ARTICLE_SLUGS } from './seed-articles'

describe('built-in guide sections', () => {
  it('files every built-in article in exactly one section', () => {
    const filed = GUIDE_SECTIONS.flatMap((g) => g.articles)
    expect(new Set(filed).size).toBe(filed.length)
    expect([...filed].sort()).toEqual([...SYSTEM_ARTICLE_SLUGS].sort())
  })

  it('uses addresses that cannot clash with the guide itself', () => {
    for (const g of GUIDE_SECTIONS) expect(g.slug.startsWith('aegis-guide-')).toBe(true)
  })
})
