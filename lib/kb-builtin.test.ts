import { describe, expect, it } from 'vitest'
import { hasPending, summarizeBuiltIn, type BuiltInEntry } from './kb-builtin'
import { CONTENT_VERSION, SYSTEM_ARTICLE_SLUGS } from './seed-articles'
import { POLICY_SLUGS } from './seed-policies'
import { PROCEDURE_SLUGS } from './seed-procedures'
import { TRAINING_SLUGS } from './seed-training'

const catalog: BuiltInEntry[] = [
  { slug: 'g-current', kind: 'guide', version: 5 },
  { slug: 'g-old', kind: 'guide', version: 5 },
  { slug: 'g-missing', kind: 'guide', version: 5 },
  { slug: 'g-edited', kind: 'guide', version: 5 },
  { slug: 't-have', kind: 'template', version: null },
  { slug: 't-missing', kind: 'template', version: null },
]

describe('summarizeBuiltIn', () => {
  const rows = [
    { slug: 'g-current', is_system: true, content_version: 5 },
    { slug: 'g-old', is_system: true, content_version: '4' },
    { slug: 'g-edited', is_system: false, content_version: 3 },
    { slug: 't-have', is_system: true, content_version: 1 },
    { slug: 'someone-elses', is_system: false, content_version: 1 },
  ]

  it('counts each guide article as current, missing, older or edited', () => {
    expect(summarizeBuiltIn(catalog, rows).guide).toEqual({ total: 4, current: 1, missing: 1, outdated: 1, edited: 1 })
  })

  it('treats templates as insert-only: present is current, whatever its version', () => {
    expect(summarizeBuiltIn(catalog, rows).templates).toEqual({ total: 2, current: 1, missing: 1, outdated: 0, edited: 0 })
  })

  it('an edited article is never counted as waiting for an update', () => {
    const s = summarizeBuiltIn(catalog, [
      { slug: 'g-current', is_system: true, content_version: 5 },
      { slug: 'g-old', is_system: false, content_version: 1 },
      { slug: 'g-missing', is_system: true, content_version: 5 },
      { slug: 'g-edited', is_system: false, content_version: 1 },
    ]).guide
    expect(s.outdated).toBe(0)
    expect(hasPending(s)).toBe(false)
  })

  it('pending means something is missing or older', () => {
    const s = summarizeBuiltIn(catalog, rows)
    expect(hasPending(s.guide)).toBe(true)
    expect(hasPending(s.templates)).toBe(true)
  })
})

describe('the shipped catalog', () => {
  it('has one entry per address, so every count is about one article', () => {
    const all = [...SYSTEM_ARTICLE_SLUGS, ...POLICY_SLUGS, ...PROCEDURE_SLUGS, ...TRAINING_SLUGS]
    expect(new Set(all).size).toBe(all.length)
  })

  it('ships a guide version above zero', () => {
    expect(CONTENT_VERSION).toBeGreaterThan(0)
  })
})
