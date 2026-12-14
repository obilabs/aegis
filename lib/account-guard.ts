/**
 * Who may take access away from an account that holds the owner or an
 * administrator role: by changing its roles or status, or by deleting its
 * person.
 *
 *   - Only an owner changes or removes an owner.
 *   - Only an active owner or admin (core's built-in roles) changes or
 *     removes an administrator (any role holding admin:full).
 *   - Nobody takes away the last active owner.
 *   - Only an owner changes the emergency account (core's recovery role)
 *     or its person: suspend, unsuspend, delete, edit.
 *
 * `decideAccountChange` is pure; `accountGuardFacts` reads the facts on the
 * caller's client, so a route can check them inside its transaction. Core's
 * account_roles triggers keep their own rules (only an owner grants owner,
 * the last owner grant stays) underneath.
 */
import { accountIsAdminSql } from '@/lib/roles'
import type { GrantDecision } from '@/lib/role-grants'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

export interface AccountGuardFacts {
  /** The actor is an active built-in owner. */
  actorIsOwner: boolean
  /** The actor is an active built-in owner or admin. */
  actorIsAdmin: boolean
  /** The target account holds the built-in owner role. */
  targetHoldsOwner: boolean
  /** The target account holds a role with admin:full. */
  targetIsAdmin: boolean
  /** No other active account holds the owner role. */
  targetIsLastActiveOwner: boolean
  /** The target account is the emergency account (core's recovery role). */
  targetHoldsRecovery: boolean
}

export async function accountGuardFacts(db: Db, actorId: string, targetAccountId: string): Promise<AccountGuardFacts> {
  const r = await db.query(
    `SELECT
       EXISTS (SELECT 1 FROM accounts a WHERE a.id = $1
                 AND core_account_holds_built_in_role(a.id, a.organization_id, ARRAY['owner'])) AS actor_is_owner,
       EXISTS (SELECT 1 FROM accounts a WHERE a.id = $1
                 AND core_account_is_admin(a.id, a.organization_id)) AS actor_is_admin,
       EXISTS (SELECT 1 FROM account_roles ar JOIN roles r ON r.id = ar.role_id
                WHERE ar.account_id = $2 AND r.is_built_in AND r.name = 'owner') AS target_holds_owner,
       COALESCE((SELECT ${accountIsAdminSql('t.id')} FROM accounts t WHERE t.id = $2), false) AS target_is_admin,
       NOT EXISTS (SELECT 1 FROM account_roles ar
                     JOIN roles r ON r.id = ar.role_id AND r.is_built_in AND r.name = 'owner'
                     JOIN accounts o ON o.id = ar.account_id
                    WHERE o.id <> $2 AND o.status = 'active'
                      AND o.organization_id = (SELECT organization_id FROM accounts WHERE id = $2)) AS last_owner,
       COALESCE(core_account_holds_recovery($2), false) AS target_holds_recovery`,
    [actorId, targetAccountId],
  )
  const row = r.rows[0] ?? {}
  return {
    actorIsOwner: row.actor_is_owner === true,
    actorIsAdmin: row.actor_is_admin === true,
    targetHoldsOwner: row.target_holds_owner === true,
    targetIsAdmin: row.target_is_admin === true,
    targetIsLastActiveOwner: row.target_holds_owner === true && row.last_owner === true,
    targetHoldsRecovery: row.target_holds_recovery === true,
  }
}

/** May the actor change the target's roles or status, or remove the account? */
export function decideAccountChange(facts: AccountGuardFacts, opts: { removesAccess: boolean }): GrantDecision {
  if (facts.targetHoldsRecovery && !facts.actorIsOwner) {
    return { ok: false, status: 403, error: 'Only an owner can change the emergency account.' }
  }
  if (facts.targetHoldsOwner && !facts.actorIsOwner) {
    return { ok: false, status: 403, error: "Only an owner can change or remove an owner's access." }
  }
  if (facts.targetIsAdmin && !facts.actorIsAdmin) {
    return { ok: false, status: 403, error: "Only an owner or admin can change or remove an administrator's access." }
  }
  if (opts.removesAccess && facts.targetIsLastActiveOwner) {
    return {
      ok: false,
      status: 409,
      error: 'This is the last owner. Make someone else an owner first.',
    }
  }
  return { ok: true }
}
