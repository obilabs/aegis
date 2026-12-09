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
    expect(deleteRefusal(cat, 0, 1, { articles: 'delete' })).toBe('has_children')
  })
})
