/**
 * Route guards for session-authenticated API routes.
 *
 * Every route under app/api must either call one of these (or another guard
 * listed in lib/route-guards.test.ts) or be listed there with a reason. The test fails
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
  getAccountRoleNames,
  getTicketAccessFilter,
  getUserPermissions,
  type UserPermissions,
} from '@/lib/permissions'
import { accountIsAdminSql } from '@/lib/roles'
import { findAccessibleTicket } from '@/lib/ticket-attachments'
import { pool } from '@/lib/db'
import { guardRefusal } from '@/lib/api-reply'
import { isDatabaseUnavailable } from '@/lib/db-availability'

export interface AccessContext {
  userId: string
  orgId: string
  email: string
  perms: UserPermissions
  /** Names of the roles the account holds (folder grants name roles). */
  roleNames: string[]
}

export { accessLevel, allows, type AccessLevel } from '@/lib/access-policy'
import { allows } from '@/lib/access-policy'

const unauthorized = (request: Request) => guardRefusal(request, 401, 'unauthorized', 'Unauthorized')
const forbidden = (request: Request, message: string) => guardRefusal(request, 403, 'forbidden', message)

/** No database connection could be had: a 503 the caller retries, not a verdict on them. */
const busy = (request: Request) => guardRefusal(request, 503, 'unavailable', 'The service is busy. Try again shortly.')

/** Any signed-in user with an application account in this organization. */
export async function requireUser(request: Request): Promise<AccessContext | NextResponse> {
  let ctx
  try {
    ctx = await getAuthContext(request)
  } catch (err) {
    if (isDatabaseUnavailable(err)) return busy(request)
    return forbidden(request, 'No application account for this session')
  }
  if (!ctx) return unauthorized(request)
  let perms: UserPermissions
  let roleNames: string[]
  try {
    ;[perms, roleNames] = await Promise.all([getUserPermissions(ctx.userId), getAccountRoleNames(ctx.userId)])
  } catch (err) {
    if (isDatabaseUnavailable(err)) return busy(request)
    throw err
  }
  return { userId: ctx.userId, orgId: ctx.orgId, email: ctx.session.user.email, perms, roleNames }
}

/** Staff: admin, or a role that works tickets beyond its own. */
export async function requireStaff(request: Request): Promise<AccessContext | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  return allows(ctx.perms, { level: 'staff' }) ? ctx : forbidden(request, 'Staff access required')
}

/** Admin, or any role holding the permission. */
export async function requirePermission(
  request: Request,
  permission: AegisPermission,
): Promise<AccessContext | NextResponse> {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  return allows(ctx.perms, { permission }) ? ctx : forbidden(request, `Requires the ${permission} permission`)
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
  if (!ticket) return guardRefusal(request, 404, 'not_found', 'Ticket not found')
  if (opts.staffOnly && !allows(ctx.perms, { level: 'staff' })) {
    return forbidden(request, 'Staff access required')
  }
  return ctx
}

/** SQL clause scoping a tickets alias to the caller (re-exported for list routes). */
export { getTicketAccessFilter }

/**
 * Boolean checks for routes that keep their own response shape. These read
 * the account's roles (account_roles), so an administrator granted the role
 * later passes exactly like the first one.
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

/** Admin check for an account id (API-key requests carry one). */
export async function isAdminIdentity(id: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT ${accountIsAdminSql('ac.id')} AS is_admin
       FROM accounts ac
      WHERE ac.id::text = $1 AND ac.status = 'active'`,
    [id],
  )
  return res.rows[0]?.is_admin === true
}

/** Staff check for an account id (see isAdminIdentity). */
export async function isStaffIdentity(id: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT aegis_account_is_staff(ac.id) AS staff
       FROM accounts ac
      WHERE ac.id::text = $1 AND ac.status = 'active'`,
    [id],
  )
  return res.rows[0]?.staff === true
}
