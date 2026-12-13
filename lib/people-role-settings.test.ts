import { describe, expect, it, vi } from 'vitest'
import { PEOPLE_ROLES } from './item-types'
import {
  OPTIONAL_PEOPLE_ROLES,
  PEOPLE_ROLE_EXPLANATIONS,
  getTrackedRoles,
  isRoleShown,
  optionalTracked,
  parseTrackedInput,
  roleHolderCounts,
  roleTrackedSql,
  roleTurnedOffMessage,
  setTrackedRoles,
  trackedRoles,
} from './people-role-settings'

describe('trackedRoles', () => {
  it('tracks every role when the key is missing, so existing installs lose nothing', () => {
    expect(trackedRoles({})).toEqual([...PEOPLE_ROLES])
    expect(trackedRoles(null)).toEqual([...PEOPLE_ROLES])
    expect(trackedRoles(undefined)).toEqual([...PEOPLE_ROLES])
    expect(trackedRoles({ industry: 'dental' })).toEqual([...PEOPLE_ROLES])
  })

  it('treats a value that is not a list as missing', () => {
    expect(trackedRoles({ people_roles_tracked: 'sme' })).toEqual([...PEOPLE_ROLES])
    expect(trackedRoles({ people_roles_tracked: null })).toEqual([...PEOPLE_ROLES])
  })

  it('keeps the listed optional roles and always license_holder', () => {
    expect(trackedRoles({ people_roles_tracked: ['sme', 'service_owner'] }))
      .toEqual(['sme', 'service_owner', 'license_holder'])
    expect(trackedRoles({ people_roles_tracked: [] })).toEqual(['license_holder'])
  })

  it('ignores unknown names, and license_holder cannot be turned off', () => {
    expect(trackedRoles({ people_roles_tracked: ['boss', 'owner'] })).toEqual(['owner', 'license_holder'])
    expect(trackedRoles({ people_roles_tracked: ['license_holder'] })).toEqual(['license_holder'])
  })
})

describe('the optional list', () => {
  it('is every people role except license_holder, each with its explanation', () => {
    expect([...OPTIONAL_PEOPLE_ROLES].sort()).toEqual(PEOPLE_ROLES.filter(r => r !== 'license_holder').sort())
    for (const r of OPTIONAL_PEOPLE_ROLES) expect(PEOPLE_ROLE_EXPLANATIONS[r].length).toBeGreaterThan(10)
  })

  it('optionalTracked drops license_holder and keeps settings-page order', () => {
    expect(optionalTracked(['owner', 'license_holder', 'service_owner'])).toEqual(['service_owner', 'owner'])
  })
})

describe('parseTrackedInput', () => {
  it('accepts optional role names, in settings-page order, without repeats', () => {
    expect(parseTrackedInput(['sme', 'service_owner', 'sme'])).toEqual({ ok: true, value: ['service_owner', 'sme'] })
    expect(parseTrackedInput([])).toEqual({ ok: true, value: [] })
  })

  it('refuses anything else', () => {
    expect(parseTrackedInput('sme').ok).toBe(false)
    expect(parseTrackedInput(undefined).ok).toBe(false)
    expect(parseTrackedInput(['license_holder']).ok).toBe(false)
    expect(parseTrackedInput(['boss']).ok).toBe(false)
    expect(parseTrackedInput([1]).ok).toBe(false)
  })
})

describe('isRoleShown', () => {
  const tracked = trackedRoles({ people_roles_tracked: ['owner'] })
  it('hides untracked people roles only', () => {
    expect(isRoleShown('owner', tracked)).toBe(true)
    expect(isRoleShown('license_holder', tracked)).toBe(true)
    expect(isRoleShown('sme', tracked)).toBe(false)
    expect(isRoleShown('service_owner', tracked)).toBe(false)
    expect(isRoleShown(null, tracked)).toBe(true)
    expect(isRoleShown('admin_login', tracked)).toBe(true)
    expect(isRoleShown('primary', tracked)).toBe(true)
  })
})

describe('roleTurnedOffMessage', () => {
  it('names the role and where to turn it on', () => {
    expect(roleTurnedOffMessage('sme')).toBe('The Subject matter expert role is turned off in Settings > People roles')
  })
})

describe('roleTrackedSql', () => {
  const sql = roleTrackedSql('org.settings', 'l.role')
  it('lets through roles that are not optional, a missing or non-list key, and listed roles', () => {
    expect(sql).toContain("COALESCE(l.role, '') <> ALL (ARRAY[")
    for (const r of OPTIONAL_PEOPLE_ROLES) expect(sql).toContain(`'${r}'`)
    expect(sql).not.toContain("'license_holder'")
    expect(sql).toContain("jsonb_typeof(org.settings -> 'people_roles_tracked') IS DISTINCT FROM 'array'")
    expect(sql).toContain("(org.settings -> 'people_roles_tracked') @> to_jsonb((l.role)::text)")
  })
})

describe('reader and writer', () => {
  const ORG = '00000000-0000-4000-8000-000000000001'

  it('reads the organization settings from aegis_organization_details', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ settings: { people_roles_tracked: ['sme'] } }] })
    expect(await getTrackedRoles(ORG, { query })).toEqual(['sme', 'license_holder'])
    expect(query.mock.calls[0][1]).toEqual([ORG])
  })

  it('writes only the people_roles_tracked key and returns before and after', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ before: {}, after: { people_roles_tracked: ['owner'] } }],
    })
    const r = await setTrackedRoles(ORG, ['owner'], { query })
    expect(r.before).toEqual([...PEOPLE_ROLES])
    expect(r.after).toEqual(['owner', 'license_holder'])
    const [sql, params] = query.mock.calls[0]
    expect(sql).toContain("jsonb_set(COALESCE(d.settings, '{}'::jsonb), '{people_roles_tracked}'")
    expect(sql).toContain('INSERT INTO aegis_organization_details')
    expect(sql).toContain('ON CONFLICT (organization_id) DO UPDATE')
    expect(sql).not.toMatch(/item_links/)
    expect(params).toEqual([ORG, '["owner"]'])
  })

  it('counts holders per role from the links, zero where none', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ role: 'sme', people: 2, former_people: 1, links: 4 }] })
    const counts = await roleHolderCounts(ORG, { query })
    expect(counts.sme).toEqual({ people: 2, formerPeople: 1, links: 4 })
    expect(counts.owner).toEqual({ people: 0, formerPeople: 0, links: 0 })
  })
})
