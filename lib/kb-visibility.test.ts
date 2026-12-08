import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: { query: async () => ({ rows: [] }) } }))

const { isKbStaff, kbVisibilityPredicate } = await import('./kb-visibility')

const anon = {
  userId: null, userRole: null, userRoleId: null, contactId: null, companyId: null,
  locationId: null, departmentId: null, jobTitleId: null, employmentTypeId: null,
}

describe('kb visibility rule', () => {
  it('treats only staff roles as staff', () => {
    expect(isKbStaff({ ...anon, userId: 'u', userRole: 'End User' })).toBe(false)
    expect(isKbStaff({ ...anon, userId: 'u', userRole: 'Technician' })).toBe(true)
    expect(isKbStaff({ ...anon, userRole: 'Technician' })).toBe(false)
  })

  it('folds internal to FALSE for a signed-in non-staff viewer', () => {
    const { sql } = kbVisibilityPredicate({ ...anon, userId: 'u', userRole: 'End User' })
    expect(sql).toMatch(/'internal' AND FALSE/)
    expect(sql).toMatch(/'authenticated' AND TRUE/)
  })

  it('folds internal to TRUE for staff', () => {
    const { sql } = kbVisibilityPredicate({ ...anon, userId: 'u', userRole: 'Helpdesk Admin' })
    expect(sql).toMatch(/'internal' AND TRUE/)
  })

  it('allows only public for an anonymous viewer', () => {
    const { sql } = kbVisibilityPredicate(anon)
    expect(sql).toMatch(/'internal' AND FALSE/)
    expect(sql).toMatch(/'authenticated' AND FALSE/)
  })

  it('numbers its parameters from startIndex', () => {
    const { sql, params } = kbVisibilityPredicate(anon, { startIndex: 2 })
    expect(params).toHaveLength(7)
    expect(sql).toContain('$2')
    expect(sql).toContain('$8')
    expect(sql).not.toContain('$9')
  })
})
