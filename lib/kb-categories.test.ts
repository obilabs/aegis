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

  it('refuses to delete the built-in category or one that is not empty', () => {
    expect(deleteRefusal({ is_system: true }, 0)).toBe('system')
    expect(deleteRefusal({ is_system: false }, 3)).toBe('not_empty')
    expect(deleteRefusal({ is_system: null }, 0)).toBeNull()
  })
})
