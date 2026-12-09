import { describe, expect, it } from 'vitest'
import { ancestorCrumbs, browseTree, childCards, topLevelCards, withinVisibleBranches, type BrowseRow } from './kb-category-browse'

const row = (id: string, parent_id: string | null, direct_count: number, sort_order = 0): BrowseRow => ({
  id, name: id.toUpperCase(), slug: id, description: null, icon: null, parent_id, sort_order, direct_count,
})

// guide (0) > tickets (2) > sla (3); guide > empty (0); network (1); hidden-top (0)
const rows = [
  row('guide', null, 0, 1),
  row('tickets', 'guide', 2, 1),
  row('sla', 'tickets', 3),
  row('empty', 'guide', 0, 2),
  row('network', null, 1, 2),
  row('nothing', null, 0, 3),
]

describe('browseTree', () => {
  it('adds counts up through every level', () => {
    const t = new Map(browseTree(rows).map((n) => [n.id, n.total_count]))
    expect(t.get('sla')).toBe(3)
    expect(t.get('tickets')).toBe(5)
    expect(t.get('guide')).toBe(5)
    expect(t.get('network')).toBe(1)
    expect(t.get('empty')).toBe(0)
  })

  it('reads counts that arrive as strings', () => {
    const t = browseTree([{ ...row('a', null, 0), direct_count: '4' as unknown as number }])
    expect(t[0].total_count).toBe(4)
  })
})

describe('topLevelCards', () => {
  it('shows only top-level categories with something visible below them, in order', () => {
    expect(topLevelCards(browseTree(rows)).map((c) => [c.slug, c.article_count])).toEqual([
      ['guide', 5],
      ['network', 1],
    ])
  })
})

describe('childCards', () => {
  it('lists non-empty direct sub-categories with subtree counts', () => {
    const tree = browseTree(rows)
    expect(childCards(tree, 'guide').map((c) => [c.slug, c.article_count])).toEqual([['tickets', 5]])
    expect(childCards(tree, 'tickets').map((c) => c.slug)).toEqual(['sla'])
    expect(childCards(tree, 'sla')).toEqual([])
  })
})

describe('ancestorCrumbs', () => {
  it('returns the path above a category, top first', () => {
    const tree = browseTree(rows)
    expect(ancestorCrumbs(tree, 'sla')).toEqual([
      { name: 'GUIDE', slug: 'guide' },
      { name: 'TICKETS', slug: 'tickets' },
    ])
    expect(ancestorCrumbs(tree, 'guide')).toEqual([])
  })
})

describe('withinVisibleBranches', () => {
  it('drops a category whose parent is hidden, even if it passes itself', () => {
    const flagged = [
      { ...row('top', null, 0), shown: false },
      { ...row('child', 'top', 1), shown: true },
      { ...row('other', null, 1), shown: true },
    ]
    expect(withinVisibleBranches(flagged, (r) => r.shown).map((r) => r.id)).toEqual(['other'])
  })
})
