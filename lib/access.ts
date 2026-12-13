/**
 * Route guards for internal (session-authenticated) API routes.
 *
 * Every route under app/api/portal, app/api/settings, app/api/admin and
 * app/api/ai must either call one of these (or another guard listed in
 * lib/route-guards.test.ts) or be listed there with a reason. The test fails
 * when a route is added without either.
 *
 * Roles resolve to three levels (lib/permissions.ts):
 *   - admin: role with admin:full
 *   - staff: admin, or ticket_access "team"/"all" (technicians, helpdesk, managers)
 *   - end user: ticket_access "own" — their own tickets, the KB, their account
 *
 * Each guard returns a context on success or a NextResponse to return as-is:
 *
 *   const ctx = await requireStaff(request)
 *   if (ctx instanceof NextResponse) return ctx
 */

import { NextResponse } from 'next/server'
import { getAuthContext } from '@/lib/org'
import type { AegisPermission } from '@obilabs/core'
import {
  getTicketAccessFilter,
  getUserPermissions,
  permissionsFromRole,
  type UserPermissions,
} from '@/lib/permissions'
import { roleIsAdminSql } from '@/lib/roles'
import { findAccessibleTicket } from '@/lib/ticket-attachments'
import { pool } from '@/lib/db'

export interface AccessContext {
  userId: string
  orgId: string
  email: string
  perms: UserPermissions
}

export { accessLevel, allows, type AccessLevel } from '@/lib/access-policy'
import { allows } from '@/lib/access-policy'

const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
const forbidden = (error: string) => NextResponse.json({ error }, { status: 403 })

/** Any signed-in user with an application account in this organization. */
export async function requireUser(request: Request): Promise<AccessContext | NextResponse> {
  let ctx
  try {
    ctx = await getAuthContext(request)
  } catch {
    return forbidden('No application account for this session')
  }
  if (!ctx) return unauthorized()
  const perms = await getUserPermissions(ctx.userId)
  return { userId: ctx.userId, orgId: ctx.orgId, email: ctx.session.user.email, perms }
}

/** Staff: admin, or a role that works tickets beyond its own. */
export async function requireStaff(request: Request): Promise<AccessContext | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  return allows(ctx.perms, { level: 'staff' }) ? ctx : forbidden('Staff access required')
}

/** Admin, or any role holding the permission. */
export async function requirePermission(
  request: Request,
  permission: AegisPermission,
): Promise<AccessContext | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  return allows(ctx.perms, { permission }) ? ctx : forbidden(`Requires the ${permission} permission`)
}

/**
 * The ticket must be inside the caller's ticket_access scope (same filter as
 * the ticket read). Out of scope reads as not found. `staffOnly` additionally
 * refuses end users (for actions such as claiming or editing tasks).
 */
export async function requireTicketAccess(
  request: Request,
  ticketId: string,
  opts: { staffOnly?: boolean } = {},
): Promise<AccessContext | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const ticket = await findAccessibleTicket(ticketId, ctx.userId, ctx.orgId)
  if (!ticket) return NextResponse.json({ error: 'Ticket not found' }, { status: 404 })
  if (opts.staffOnly && !allows(ctx.perms, { level: 'staff' })) {
    return forbidden('Staff access required')
  }
  return ctx
}

/** SQL clause scoping a tickets alias to the caller (re-exported for list routes). */
export { getTicketAccessFilter }

/**
 * Boolean checks for routes that keep their own response shape. These read
 * the application role (users.role_id -> user_roles.permissions), so an
 * administrator granted the role later passes exactly like the first admin.
 * Do not check the Better Auth session role (`session.user.role`): it is only
 * set to 'admin' for the account created at setup.
 */
export async function requestAllows(
  request: Request,
  need: { level?: 'staff' | 'admin'; permission?: AegisPermission; triage?: boolean },
): Promise<boolean> {
  const ctx = await requireUser(request)
  return !(ctx instanceof NextResponse) && allows(ctx.perms, need)
}

export const isAdminRequest = (request: Request) => requestAllows(request, { level: 'admin' })
export const isStaffRequest = (request: Request) => requestAllows(request, { level: 'staff' })

/**
 * Admin check for an identity that may be either an application users.id or
 * a Better Auth user id (API-key requests carry either). Uses the application
 * role, never "user".role.
 */
export async function isAdminIdentity(id: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT ${roleIsAdminSql('ur')} AS is_admin
       FROM users u
       JOIN user_roles ur ON ur.id = u.role_id
      WHERE u.id::text = $1
         OR u.email = (SELECT email FROM "user" WHERE id = $1)
      LIMIT 1`,
    [id],
  )
  return res.rows[0]?.is_admin === true
}

/** Staff check for a users.id or Better Auth user id (see isAdminIdentity). */
export async function isStaffIdentity(id: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT ur.permissions AS p
       FROM users u
       JOIN user_roles ur ON ur.id = u.role_id
      WHERE u.id::text = $1
         OR u.email = (SELECT email FROM "user" WHERE id = $1)
      LIMIT 1`,
    [id],
  )
  const p = res.rows[0]?.p
  return !!p && allows(permissionsFromRole(p), { level: 'staff' })
}
