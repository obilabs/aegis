import { describe, expect, it } from 'vitest'
import { folderAccess, folderAccessFilter, type FolderAccess } from './folder-access'

const admin: FolderAccess = { isAdmin: true, isStaff: true, roles: ['admin'] }
const tech: FolderAccess = { isAdmin: false, isStaff: true, roles: ['technician'] }
const endUser: FolderAccess = { isAdmin: false, isStaff: false, roles: ['member'] }

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

describe('folderAccess', () => {
  const perms = (over: Partial<{ adminAccess: boolean; ticketAccess: 'own' | 'team' | 'all' }> = {}) =>
    ({ permissions: over.adminAccess ? ['admin:full'] : [], ticketAccess: 'own', adminAccess: false, ...over }) as never

  it('reads admin from the permissions, not from a role name', () => {
    expect(folderAccess(perms({ adminAccess: true }), ['HR'])).toEqual({ isAdmin: true, isStaff: true, roles: ['HR'] })
    expect(folderAccess(perms(), ['admin']).isAdmin).toBe(false)
  })

  it('a technician is staff but not admin, and keeps every role name', () => {
    expect(folderAccess(perms({ ticketAccess: 'all' }), ['technician', 'HR'])).toEqual({
      isAdmin: false,
      isStaff: true,
      roles: ['technician', 'HR'],
    })
  })

  it('an account with no role is neither, and matches no folder grant', () => {
    expect(folderAccess(perms(), [])).toEqual({ isAdmin: false, isStaff: false, roles: [] })
  })
})

describe('folderAccessFilter', () => {
  it('does not restrict an admin, and asks for no parameters', () => {
    expect(folderAccessFilter(admin, 3, { folderId: 'd.folder_id', nullable: true })).toEqual({
      clause: '',
      params: [],
    })
  })

  it('restricts a technician to folders their role is granted', () => {
    const { clause, params } = folderAccessFilter(tech, 3, { folderId: 'd.folder_id', nullable: true })
    expect(params).toEqual([['technician']])
    expect(squash(clause)).toBe(
      'AND ( d.folder_id IS NULL OR f.is_restricted = false ' +
        'OR EXISTS ( SELECT 1 FROM folder_permissions fp ' +
        'WHERE fp.folder_id = d.folder_id AND fp.role = ANY ($3::text[]) ) )',
    )
  })

  it('restricts an end user the same way (staff is not a bypass)', () => {
    const { clause, params } = folderAccessFilter(endUser, 3, { folderId: 'd.folder_id', nullable: true })
    expect(params).toEqual([['member']])
    expect(clause).toContain('fp.role = ANY ($3::text[])')
  })

  it('omits the NULL branch when the folder id cannot be null', () => {
    const { clause } = folderAccessFilter(endUser, 2, { folderId: 'f.id' })
    expect(squash(clause)).toBe(
      'AND ( f.is_restricted = false ' +
        'OR EXISTS ( SELECT 1 FROM folder_permissions fp ' +
        'WHERE fp.folder_id = f.id AND fp.role = ANY ($2::text[]) ) )',
    )
    expect(clause).not.toContain('IS NULL')
  })

  it('uses the parameter index it is given', () => {
    expect(folderAccessFilter(endUser, 7, { folderId: 'f.id' }).clause).toContain('fp.role = ANY ($7::text[])')
  })

  it('takes the restricted-flag expression from the caller', () => {
    const { clause } = folderAccessFilter(endUser, 2, { folderId: 'f.id', isRestricted: 'par.is_restricted' })
    expect(clause).toContain('par.is_restricted = false')
  })

  it('always names a role parameter for a non-admin, so the clause cannot be a no-op', () => {
    for (const access of [tech, endUser]) {
      const { clause, params } = folderAccessFilter(access, 1, { folderId: 'f.id' })
      expect(params).toHaveLength(1)
      expect(clause).toContain('EXISTS')
    }
  })
})
