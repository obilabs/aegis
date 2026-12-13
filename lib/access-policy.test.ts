import { describe, expect, it } from 'vitest'
import { accessLevel, allows } from '@/lib/access-policy'

import type { UserPermissions } from '@/lib/roles'

const endUser: UserPermissions = { permissions: [], ticketAccess: 'own', adminAccess: false }
const tech: UserPermissions = { permissions: ['credentials:read'], ticketAccess: 'team', adminAccess: false }
const reader: UserPermissions = { permissions: ['tickets:write', 'reports:read'], ticketAccess: 'all', adminAccess: false }
const admin: UserPermissions = { permissions: ['admin:full'], ticketAccess: 'all', adminAccess: true }

describe('access levels', () => {
  it('maps roles to levels', () => {
    expect(accessLevel(endUser)).toBe('end_user')
    expect(accessLevel(tech)).toBe('staff')
    expect(accessLevel(reader)).toBe('staff')
    expect(accessLevel(admin)).toBe('admin')
  })

  it('staff routes refuse end users', () => {
    expect(allows(endUser, { level: 'staff' })).toBe(false)
    expect(allows(tech, { level: 'staff' })).toBe(true)
    expect(allows(admin, { level: 'staff' })).toBe(true)
  })

  it('admin routes refuse everyone but admins', () => {
    expect(allows(reader, { level: 'admin' })).toBe(false)
    expect(allows(admin, { level: 'admin' })).toBe(true)
  })

  it('permissions are required unless admin', () => {
    expect(allows(tech, { permission: 'settings:write' })).toBe(false)
    expect(allows({ ...endUser, permissions: ['settings:write'] }, { permission: 'settings:write' })).toBe(true)
    expect(allows(admin, { permission: 'settings:write' })).toBe(true)
  })

  it('a permission does not stand in for a neighbouring one', () => {
    expect(allows({ ...endUser, permissions: ['settings:read'] }, { permission: 'settings:write' })).toBe(false)
    expect(allows(tech, { permission: 'credentials:write' })).toBe(false)
  })
})
