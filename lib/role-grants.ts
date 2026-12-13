/**
 * Role-grant policy — who may put which role on which account.
 *
 * Principle 1 (admin is bootstrapped once, then only granted):
 *   - Account creation never carries an administrator role, whatever the
 *     caller sends. The account is created, then an existing admin grants the
 *     role as a separate, audited action.
 *   - Granting an administrator role (one holding `admin:full`) — or changing
 *     the role/status of an account that currently has one — requires the
 *     actor to be an admin. The `accounts:write` permission alone is not enough.
 *   - Nobody changes their own role.
 *   - Only an active owner or admin (the built-in roles) gives or removes a
 *     role at all; `accounts:write` or a custom role with `admin:full` does
 *     not. Checked here so the answer is a clean 403, and again by core.
 *   - The last active admin cannot be removed.
 *
 * The database (core account_roles) also refuses a grant by anyone but an
 * active owner or admin, a self-grant and removing the last owner.
 *
 * The decision functions are pure so the policy is unit-tested directly; the
 * routes resolve the facts (is the role admin? is the target admin?) and call
 * them.
 */

import { pool } from '@/lib/db'
import { accountIsAdminSql, roleIsAdminSql } from '@/lib/roles'

/** 403 for a refused grant; 409 for the last-admin conflict. */
export type GrantDecision = { ok: true } | { ok: false; status: 403 | 409; error: string }

const ALLOW: GrantDecision = { ok: true }

export function decideRoleOnCreate(input: { roleIsAdmin: boolean; actorCanGrant: boolean }): GrantDecision {
  if (input.roleIsAdmin) {
    return {
      ok: false,
      status: 403,
      error:
        'New accounts cannot be created with an administrator role. Create the account, then have an administrator grant the role.',
    }
  }
  if (!input.actorCanGrant) return { ok: false, status: 403, error: ONLY_OWNER_OR_ADMIN }
  return ALLOW
}

const ONLY_OWNER_OR_ADMIN = 'Only an owner or admin gives roles.'

export function decidePrivilegedUpdate(input: {
  actorUserId: string
  actorIsAdmin: boolean
  /** the actor holds the built-in owner or admin role (core's granters) */
  actorCanGrant: boolean
  targetUserId: string
  /** role_id is part of this update */
  changesRole: boolean
  /** the role being assigned holds admin:full */
  newRoleIsAdmin: boolean
  /** the target currently holds a role with admin:full */
  targetIsAdmin: boolean
  /** role_id / status / contact_id is part of this update */
  touchesPrivileged: boolean
}): GrantDecision {
  if (input.changesRole && input.actorUserId === input.targetUserId) {
    return { ok: false, status: 403, error: 'You cannot change your own role.' }
  }
  if (input.changesRole && input.newRoleIsAdmin && !input.actorIsAdmin) {
    return {
      ok: false,
      status: 403,
      error: 'Only an administrator can grant an administrator role.',
    }
  }
  if (input.touchesPrivileged && input.targetIsAdmin && !input.actorIsAdmin) {
    return {
      ok: false,
      status: 403,
      error: "Only an administrator can change an administrator's role or status.",
    }
  }
  if (input.changesRole && !input.actorCanGrant) {
    return { ok: false, status: 403, error: ONLY_OWNER_OR_ADMIN }
  }
  return ALLOW
}

/**
 * Look up a role in this org. `null` when it does not exist here (callers
 * reject the request rather than attaching a foreign / unknown role).
 */
export async function lookupRole(
  roleId: string,
  orgId: string,
): Promise<{ adminAccess: boolean } | null> {
  const res = await pool.query(
    `SELECT ${roleIsAdminSql('r')} AS is_admin
       FROM roles r WHERE r.id = $1 AND r.organization_id = $2`,
    [roleId, orgId],
  )
  if (res.rows.length === 0) return null
  return { adminAccess: res.rows[0].is_admin === true }
}

/**
 * Last-admin guard (PRINCIPLES.md: never lock out administration). Refuses an
 * update that would take admin access off the FINAL active administrator, by
 * deactivating them or by moving them to a non-admin role. Recovery from a
 * zero-admin state is out-of-band (setup wizard / DB), never this endpoint.
 *
 * `countActiveAdmins` is called only when the update would actually cost the
 * target their admin access, so an ordinary status change costs no extra query.
 */
export async function decideLastAdmin(
  input: {
    /** the target holds admin access AND is currently active */
    targetIsActiveAdmin: boolean
    /** status is changing to something other than 'active' */
    willDeactivate: boolean
    /** role_id is part of this update */
    willChangeRole: boolean
    /** the role being assigned holds admin:full */
    newRoleIsAdmin: boolean
  },
  countActiveAdmins: () => Promise<number>,
): Promise<GrantDecision> {
  const losesAdmin =
    input.targetIsActiveAdmin &&
    (input.willDeactivate || (input.willChangeRole && !input.newRoleIsAdmin))
  if (!losesAdmin) return ALLOW
  if ((await countActiveAdmins()) > 1) return ALLOW
  return {
    ok: false,
    status: 409,
    error: 'Cannot remove the last administrator — administration would be locked out.',
  }
}

/** May this account give roles? Core's rule: an active built-in owner or admin. */
export async function accountCanGrantRoles(accountId: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT core_account_is_admin(ac.id, ac.organization_id) AS ok FROM accounts ac WHERE ac.id = $1`,
    [accountId],
  )
  return res.rows[0]?.ok === true
}

/** Does this account hold an administrator role (admin:full)? */
export async function userHasAdminRole(userId: string, orgId: string): Promise<boolean> {
  const res = await pool.query(
    `SELECT ${accountIsAdminSql('ac.id')} AS is_admin
       FROM accounts ac
      WHERE ac.id = $1 AND ac.organization_id = $2`,
    [userId, orgId],
  )
  return res.rows[0]?.is_admin === true
}

/**
 * A refusal from the database's role and account rules (core's account_roles
 * triggers, OwnerRoleRefused, an unknown row), as a status and a fixed
 * message. Raw database text never reaches the caller. Null for anything
 * else (a real error: answer 500).
 */
export function accountWriteRefusal(err: unknown): { status: 400 | 403 | 404 | 409; message: string } | null {
  const e = err as { code?: string; message?: string; constraint?: string } | null
  const msg = typeof e?.message === 'string' ? e.message : ''
  switch (e?.code) {
    case '42501':
    case 'P0001':
      if (/last owner/.test(msg)) {
        return { status: 409, message: 'The last owner cannot be removed. Make someone else an owner first.' }
      }
      if (/only an owner grants the owner role/.test(msg)) {
        return { status: 403, message: 'Only an owner can make someone an owner.' }
      }
      if (/Only an owner can remove the owner role/.test(msg)) {
        return { status: 403, message: 'Only an owner can remove the owner role.' }
      }
      if (/only an active owner or admin grants roles/.test(msg)) return { status: 403, message: ONLY_OWNER_OR_ADMIN }
      return { status: 403, message: 'This change is not allowed.' }
    case '23514':
      if (/not_self_granted/.test(String(e?.constraint))) return { status: 403, message: 'You cannot change your own role.' }
      if (/msp|pairing|origin/i.test(String(e?.constraint) + msg)) {
        return { status: 400, message: 'An account provisioned by an MSP needs the MSP pairing it belongs to.' }
      }
      return { status: 400, message: 'The account details are not valid.' }
    case '23503':
      return { status: 404, message: 'The person, role or MSP pairing was not found.' }
    case '23505':
      return { status: 409, message: 'This person or email already has an account.' }
    default:
      return null
  }
}
