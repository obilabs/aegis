/**
 * Pure access-level decisions (no I/O), used by lib/access.ts and the nav.
 * See lib/access.ts for the levels.
 */
import type { AegisPermission } from '@obilabs/core'
import { canTriage, permits, type UserPermissions } from '@/lib/roles'

export type AccessLevel = 'admin' | 'staff' | 'end_user'

/** Pure: the level a set of permissions grants. */
export function accessLevel(perms: UserPermissions): AccessLevel {
  if (perms.adminAccess) return 'admin'
  return perms.ticketAccess === 'own' ? 'end_user' : 'staff'
}

/** Pure: does the permission set satisfy the requirement? */
export function allows(
  perms: UserPermissions,
  need: { level?: 'staff' | 'admin'; permission?: AegisPermission; triage?: boolean },
): boolean {
  const level = accessLevel(perms)
  if (level === 'admin') return true
  if (need.triage && !canTriage(perms)) return false
  if (need.level === 'admin') return false
  if (need.level === 'staff' && level !== 'staff') return false
  if (need.permission && !permits(perms, need.permission)) return false
  return true
}


/**
 * Pure: may this viewer use the staff controls on a ticket page (claim,
 * status, edit, internal notes, tasks, links)? The answer from
 * /api/portal/permissions; an end user ("own" ticket access) may not, and the
 * APIs refuse them anyway. Unknown (still loading) counts as no.
 */
export function isStaffViewer(
  perms: { adminAccess?: boolean; ticketAccess?: string } | null | undefined,
): boolean {
  if (!perms) return false
  return perms.adminAccess === true || (!!perms.ticketAccess && perms.ticketAccess !== 'own')
}
