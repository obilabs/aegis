import { describe, expect, it } from 'vitest'
import { deleteRefusal, slugifyCategory, uniqueSlug } from './kb-categories'

describe('knowledge base categories', () => {
  it('makes an address from the name', () => {
    expect(slugifyCategory('Onboarding & HR')).toBe('onboarding-hr')
    expect(slugifyCategory('Café Procédures')).toBe('cafe-procedures')
    expect(slugifyCategory('  !!  ')).toBe('')
  })

  it('never reuses an address', () => {
    expect(uniqueSlug('runbooks', new Set())).toBe('runbooks')
    expect(uniqueSlug('runbooks', new Set(['runbooks']))).toBe('runbooks-2')
    expect(uniqueSlug('runbooks', new Set(['runbooks', 'runbooks-2']))).toBe('runbooks-3')
    expect(uniqueSlug('', new Set())).toBe('category')
  })

  it('never decides for the person what happens to articles', () => {
    const cat = { id: 'c1', is_system: false }
    expect(deleteRefusal({ id: 'c1', is_system: true }, 0, 0, null)).toBe('system')
    expect(deleteRefusal(cat, 0, 0, null)).toBeNull()
    expect(deleteRefusal(cat, 3, 0, null)).toBe('needs_choice')
    expect(deleteRefusal(cat, 3, 0, { articles: 'move', move_to: 'c2' })).toBeNull()
    expect(deleteRefusal(cat, 3, 0, { articles: 'move', move_to: 'c1' })).toBe('bad_target')
    expect(deleteRefusal(cat, 3, 0, { articles: 'delete' })).toBeNull()
    expect(deleteRefusal(cat, 0, 1, { articles: 'delete' })).toBe('needs_child_choice')
    expect(deleteRefusal(cat, 0, 1, null, { children: 'move_up' })).toBeNull()
    expect(deleteRefusal(cat, 0, 1, null, { children: 'move', children_to: 'c1' })).toBe('bad_child_target')
    expect(deleteRefusal(cat, 2, 1, null, { children: 'move_up' })).toBe('needs_choice')
  })
})

import { allowedParents, buildTree, descendantIds, MAX_DEPTH } from './kb-categories'

describe('category tree', () => {
  const rows = [
    { id: 'a', name: 'Admin', parent_id: null, sort_order: 2 },
    { id: 'b', name: 'Basics', parent_id: null, sort_order: 1 },
    { id: 'a1', name: 'People', parent_id: 'a', sort_order: 1 },
    { id: 'a1x', name: 'Roles', parent_id: 'a1', sort_order: 1 },
    { id: 'orphan', name: 'Lost', parent_id: 'gone', sort_order: 0 },
  ]

  it('orders parents before children and keeps a lost row at the top', () => {
    const t = buildTree(rows)
    expect(t.map((r) => r.id)).toEqual(['orphan', 'b', 'a', 'a1', 'a1x'])
    expect(t.find((r) => r.id === 'a1x')).toMatchObject({ depth: 3, path: ['Admin', 'People', 'Roles'], height: 0 })
    expect(t.find((r) => r.id === 'a')?.height).toBe(2)
  })

  it('finds everything below a category', () => {
    expect([...descendantIds(rows, 'a')].sort()).toEqual(['a1', 'a1x'])
  })

  it('offers only places that keep the tree within three levels and free of loops', () => {
    const t = buildTree(rows)
    expect(MAX_DEPTH).toBe(3)
    // A new category can go under anything at level 1 or 2.
    expect(allowedParents(t, null).map((r) => r.id).sort()).toEqual(['a', 'a1', 'b', 'orphan'])
    // "Admin" has two levels below it: it can only stay at the top.
    expect(allowedParents(t, t.find((r) => r.id === 'a')!)).toEqual([])
    // "People" (one level below it) can go under a top-level category, not under itself.
    expect(allowedParents(t, t.find((r) => r.id === 'a1')!).map((r) => r.id).sort()).toEqual(['a', 'b', 'orphan'])
  })
})
