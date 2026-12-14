import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: { query: async () => ({ rows: [] }) } }))

const { isKbStaff, kbVisibilityPredicate } = await import('./kb-visibility')

const anon = {
  user_id: null, is_staff: false, user_role_id: null, contact_id: null, company_id: null,
  location_id: null, department_id: null, job_title_id: null, employment_type_id: null,
  group_ids: [] as string[],
}

describe('kb visibility rule', () => {
  it('treats only staff roles as staff', () => {
    expect(isKbStaff({ ...anon, user_id: 'u', is_staff: false })).toBe(false)
    expect(isKbStaff({ ...anon, user_id: 'u', is_staff: true })).toBe(true)
    expect(isKbStaff({ ...anon, is_staff: true })).toBe(false)
  })

  it('folds internal to FALSE for a signed-in non-staff viewer', () => {
    const { sql } = kbVisibilityPredicate({ ...anon, user_id: 'u', is_staff: false })
    expect(sql).toMatch(/'internal' AND FALSE/)
    expect(sql).toMatch(/'authenticated' AND TRUE/)
  })

  it('folds internal to TRUE for staff', () => {
    const { sql } = kbVisibilityPredicate({ ...anon, user_id: 'u', is_staff: true })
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

  // A private article's audience is roles, companies, locations, departments,
  // job titles and employment types. There is no contact group audience: no
  // screen or API ever created a contact group, so a rule reading one could
  // never match (and the tables are gone since migration 116).
  it('checks only the audience arrays an article can carry', () => {
    const { sql } = kbVisibilityPredicate({ ...anon, user_id: 'u', contact_id: 'c' })
    expect(sql).not.toMatch(/contact_group/)
    for (const axis of ['roles', 'companies', 'locations', 'departments', 'job_titles', 'employment_types', 'groups']) {
      expect(sql).toContain(`a.visible_to_${axis}`)
    }
  })

  // A group audience (such as the built-in All staff) matches when the
  // viewer's person is in one of the article's groups; the viewer's groups
  // are a uuid[] parameter.
  it('matches a private article by the viewer\'s groups', () => {
    const groups = ['66666666-6666-4666-8666-666666666666']
    const { sql, params } = kbVisibilityPredicate({ ...anon, user_id: 'u', group_ids: groups })
    expect(sql).toMatch(/a\.visible_to_groups && \$7::uuid\[\]/)
    expect(params[6]).toEqual(groups)
  })

  it('leaves signed-in articles to any signed-in viewer, groups or not', () => {
    const { sql } = kbVisibilityPredicate({ ...anon, user_id: 'u', group_ids: [] })
    expect(sql).toMatch(/'authenticated' AND TRUE/)
  })

  it('gives every parameter an explicit uuid type', () => {
    const { sql } = kbVisibilityPredicate(anon)
    const uses = sql.match(/\$\d+(::uuid)?/g) ?? []
    expect(uses.length).toBeGreaterThan(0)
    expect(uses.every((u) => u.endsWith('::uuid'))).toBe(true)
  })
})
