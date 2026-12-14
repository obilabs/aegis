/**
 * Changing an account: its roles (core accounts.roles.grant / revoke) and its
 * status (core accounts.suspend / unsuspend), under the /api/v1/accounts
 * routes. One function holds every rule, so grant, revoke, suspend and
 * unsuspend cannot drift apart:
 *
 *   - Any change to another account needs accounts:write.
 *   - Role-grant policy (Principle 1, lib/role-grants.ts): nobody changes
 *     their own role; only an administrator grants an administrator role or
 *     changes an administrator's roles or status; only an active owner or
 *     admin gives or removes a role at all. Core's account_roles triggers
 *     back it up.
 *   - lib/account-guard.ts: an owner's roles and status are changed only by
 *     an owner, an administrator's only by an owner or admin, and the last
 *     active owner is never suspended.
 *   - The last active administrator keeps admin access (decideLastAdmin).
 *  - Suspending ends the account's sessions (core) and gives back the seats its
 *     person holds, in the same transaction (lib/services.ts).
 *   - Role and status changes are audited (account.privileged_update), and a
 *     grant or removal of administrator access gets its own entry.
 */
import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { fail, notFound } from '@/lib/api-reply'
import { accountGuardFacts, decideAccountChange } from '@/lib/account-guard'
import { alertRecoveryActivity, auditRecoveryAccountChange } from '@/lib/recovery'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { hasPermission, isAdmin } from '@/lib/permissions'
import {
  accountCanGrantRoles, accountWriteRefusal, decideLastAdmin, decidePrivilegedUpdate, lookupRole, userHasAdminRole,
} from '@/lib/role-grants'
import { accountRoleIds, setAccountRoles } from '@/lib/role-store'
import { accountIsAdminSql } from '@/lib/roles'
import { releaseSeatsAtOffboarding, type HeldSeat } from '@/lib/services'

/** core `account` columns. */
export const ACCOUNT_COLUMNS = `ac.id, ac.person_id, ac.email, ac.email_verified, ac.name, ac.photo_url, ac.status,
  ac.two_factor_enabled, ac.must_change_password, ac.last_sign_in_at, ac.suspended_at, ac.suspended_by,
  ac.suspended_reason, ac.suspended_until, ac.is_archived, ac.locked_at, ac.locked_reason, ac.locked_until,
  ac.deleted_at, ac.deleted_by, ac.deleted_reason, ac.sign_in_provider_id, ac.created_at, ac.updated_at`

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

export async function loadAccount(db: Db, id: string, orgId: string): Promise<Record<string, unknown> | null> {
  const r = await db.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ac WHERE ac.id = $1 AND ac.organization_id = $2`, [id, orgId])
  return r.rows[0] ?? null
}

/** core `accountRole` rows of an account. */
export const ACCOUNT_ROLE_SELECT = `
  SELECT ar.account_id, ar.role_id, r.name AS role_name, ar.granted_by, ar.granted_at
    FROM account_roles ar JOIN roles r ON r.id = ar.role_id`

export type AccountChange =
  | { kind: 'grant'; roleId: string }
  | { kind: 'revoke'; roleId: string }
  | { kind: 'suspend'; reason: string; until?: string | null; archived?: boolean }
  | { kind: 'unsuspend' }

export const refuse = (status: number, message: string) =>
  fail(status, status === 409 ? 'conflict' : status === 404 ? 'not_found' : status === 400 ? 'invalid_request' : 'forbidden', message)

/**
 * Apply one change to account `id` as `actorId`. Returns a refusal, or the
 * seats a suspension gave back.
 */
export async function changeAccount(
  request: NextRequest,
  actor: { userId: string; orgId: string },
  id: string,
  change: AccountChange,
): Promise<NextResponse | { released: HeldSeat[] }> {
  const { userId, orgId } = actor
  if (!(await hasPermission(userId, 'accounts:write'))) {
    return refuse(403, 'Requires the accounts:write permission')
  }

  const prev = await pool.query(
    `SELECT ac.status FROM accounts ac WHERE ac.id = $1 AND ac.organization_id = $2 AND ac.status <> 'deleted'`,
    [id, orgId],
  )
  if (prev.rows.length === 0) return notFound('Account not found')
  const priorStatus: string = prev.rows[0].status
  const priorRoles = await accountRoleIds(pool, id)

  const changesRole = change.kind === 'grant' || change.kind === 'revoke'
  let newRoles = priorRoles
  if (change.kind === 'grant') {
    const role = await lookupRole(change.roleId, orgId)
    if (!role) return refuse(400, 'Role not found')
    newRoles = [...new Set([...priorRoles, change.roleId])]
  } else if (change.kind === 'revoke') {
    if (!priorRoles.includes(change.roleId)) return notFound('The account does not hold this role')
    newRoles = priorRoles.filter(r => r !== change.roleId)
  }
  let newRolesAreAdmin = false
  for (const r of newRoles) {
    if ((await lookupRole(r, orgId))?.adminAccess) { newRolesAreAdmin = true; break }
  }
  const grantsAdmin = change.kind === 'grant' && (await lookupRole(change.roleId, orgId))?.adminAccess === true

  const targetIsAdmin = await userHasAdminRole(id, orgId)
  const actorIsAdmin = await isAdmin(userId)
  const decision = decidePrivilegedUpdate({
    actorUserId: userId,
    actorIsAdmin,
    actorCanGrant: changesRole ? await accountCanGrantRoles(userId) : false,
    targetUserId: id,
    changesRole,
    // Granting an administrator role needs an administrator.
    newRoleIsAdmin: grantsAdmin,
    targetIsAdmin,
    touchesPrivileged: true,
  })
  if (!decision.ok) return refuse(decision.status, decision.error)

  const willDeactivate = change.kind === 'suspend'
  if (id !== userId) {
    const guard = decideAccountChange(await accountGuardFacts(pool, userId, id), { removesAccess: willDeactivate })
    if (!guard.ok) return refuse(guard.status, guard.error)
  }

  if (willDeactivate || changesRole) {
    const target = await pool.query(
      `SELECT ${accountIsAdminSql('ac.id')} AS is_admin, ac.status FROM accounts ac WHERE ac.id = $1 AND ac.organization_id = $2`,
      [id, orgId],
    )
    const t = target.rows[0]
    const last = await decideLastAdmin(
      {
        targetIsActiveAdmin: t?.is_admin === true && t?.status === 'active',
        willDeactivate,
        willChangeRole: changesRole,
        newRoleIsAdmin: changesRole ? newRolesAreAdmin : t?.is_admin === true,
      },
      async () => {
        const n = await pool.query(
          `SELECT COUNT(*)::int AS n FROM accounts ac
            WHERE ac.organization_id = $1 AND ac.status = 'active' AND ${accountIsAdminSql('ac.id')}`,
          [orgId],
        )
        return n.rows[0]?.n ?? 0
      },
    )
    if (!last.ok) return refuse(last.status, last.error)
  }

  const actorIp = getClientIp(request.headers)
  let released: HeldSeat[] = []
  let recoveryRow = false
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (change.kind === 'unsuspend') {
      await client.query(
        `UPDATE accounts SET status = 'active', suspended_at = NULL, suspended_by = NULL,
                suspended_reason = NULL, suspended_until = NULL, is_archived = false
          WHERE id = $1 AND organization_id = $2 AND status IN ('active', 'suspended', 'locked')`,
        [id, orgId],
      )
    } else if (change.kind === 'suspend') {
      await client.query(
        `UPDATE accounts SET status = 'suspended', suspended_at = now(), suspended_by = $3,
                suspended_reason = $4, suspended_until = $5, is_archived = $6
          WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`,
        [id, orgId, userId, change.reason, change.until ?? null, change.archived ?? false],
      )
      // No session outlives a suspension: core ends them (account_suspended)
      // when the status changes, and keeps them as history.
      const person = await client.query(`SELECT person_id FROM accounts WHERE id = $1`, [id])
      released = await releaseSeatsAtOffboarding(client, {
        orgId, contactIds: [person.rows[0].person_id], actor: { userId, ip: actorIp },
      })
    } else {
      await setAccountRoles(client, id, newRoles, userId)
    }
    // The emergency account (owners only, above): a recovery row, alerted.
    if (change.kind === 'suspend' || change.kind === 'unsuspend') {
      recoveryRow = await auditRecoveryAccountChange(
        client, userId, change.kind === 'suspend' ? 'recovery.account_suspended' : 'recovery.account_unsuspended', id, actorIp)
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const refusal = accountWriteRefusal(error)
    if (refusal) return refuse(refusal.status, refusal.message)
    throw error
  } finally {
    client.release()
  }

  const email = (await pool.query(`SELECT email FROM accounts WHERE id = $1`, [id])).rows[0]?.email
  const oldValues: Record<string, unknown> = {}
  const newValues: Record<string, unknown> = {}
  if (changesRole) { oldValues.role_ids = priorRoles; newValues.role_ids = newRoles }
  else { oldValues.status = priorStatus; newValues.status = change.kind === 'suspend' ? 'suspended' : 'active' }
  logAudit({
    orgId, userId, action: 'account.privileged_update', actionCategory: 'update',
    entityType: 'user', entityId: id, entityName: email, oldValues, newValues, actorIp,
  })
  if (changesRole && newRolesAreAdmin !== targetIsAdmin) {
    logAudit({
      orgId, userId,
      action: newRolesAreAdmin ? 'account.admin_role.grant' : 'account.admin_role.revoke',
      actionCategory: 'update', entityType: 'user', entityId: id, entityName: email,
      oldValues: { role_ids: priorRoles, is_admin: targetIsAdmin },
      newValues: { role_ids: newRoles, is_admin: newRolesAreAdmin },
      actorIp,
    })
  }
  if (recoveryRow) await alertRecoveryActivity(pool)
  return { released }
}

export const isRefusal = (v: unknown): v is NextResponse => v instanceof NextResponse
