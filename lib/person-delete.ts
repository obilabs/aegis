/**
 * Deleting a person (a soft delete) on the caller's client, inside the
 * caller's transaction.
 *
 * A person with an account loses the account's access in the same
 * transaction: the account is suspended exactly as Settings > Users suspends
 * one (status, reason, who), its sessions are deleted, and its personal API
 * keys stop working because a key of a non-active account is refused
 * (lib/api-auth.ts). The suspension is audited on the same client. Taking
 * access away from an owner or administrator follows lib/account-guard.ts:
 * an owner's person is deleted only by an owner, an administrator's only by
 * an owner or admin, the last active owner's not at all, and nobody deletes
 * their own person. Restoring the person later does not reactivate the
 * account; an administrator does that in Settings > Users.
 *
 * The seats the person holds go back (lib/services.ts).
 */
import { accountGuardFacts, decideAccountChange } from '@/lib/account-guard'
import { auditRecoveryAccountChange } from '@/lib/recovery'
import { logAuditOnClient } from '@/lib/audit'
import { releaseSeatsAtOffboarding, type HeldSeat } from '@/lib/services'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> }

export const PERSON_DELETED_REASON = 'The person was deleted'

export type PersonDeleteResult =
  | { kind: 'not_found' }
  | { kind: 'refused'; status: 403 | 409; error: string }
  | { kind: 'deleted'; released: HeldSeat[]; suspendedAccountId: string | null; recoveryRow: boolean }

export async function softDeletePerson(
  db: Db,
  input: { personId: string; orgId: string; actorId: string; reason: string | null; actorIp?: string | null },
): Promise<PersonDeleteResult> {
  const { personId, orgId, actorId } = input
  const person = await db.query(
    `SELECT id FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL FOR UPDATE`,
    [personId, orgId],
  )
  if (person.rows.length === 0) return { kind: 'not_found' }

  const account = await db.query(
    `SELECT id, email, status FROM accounts
      WHERE person_id = $1 AND organization_id = $2 AND status <> 'deleted'
      FOR UPDATE`,
    [personId, orgId],
  )
  const acc = account.rows[0] as { id: string; email: string; status: string } | undefined
  if (acc) {
    if (acc.id === actorId) {
      return { kind: 'refused', status: 403, error: 'You cannot delete your own person.' }
    }
    const decision = decideAccountChange(await accountGuardFacts(db, actorId, acc.id), { removesAccess: true })
    if (!decision.ok) return { kind: 'refused', status: decision.status, error: decision.error }
  }

  await db.query(
    `UPDATE people SET deleted_at = NOW(), deleted_by = $3, deleted_reason = $4
      WHERE id = $1 AND organization_id = $2`,
    [personId, orgId, actorId, input.reason],
  )

  if (acc && acc.status !== 'suspended') {
    await db.query(
      `UPDATE accounts SET status = 'suspended', suspended_at = now(), suspended_by = $2, suspended_reason = $3
        WHERE id = $1`,
      [acc.id, actorId, PERSON_DELETED_REASON],
    )
  }
  if (acc) {
    // No session outlives the deletion: core ends them (person_deleted, or
    // account_suspended) and keeps them as history.
    await logAuditOnClient(db, {
      orgId,
      userId: actorId,
      action: 'account.suspend',
      actionCategory: 'update',
      entityType: 'user',
      entityId: acc.id,
      entityName: acc.email,
      oldValues: { status: acc.status },
      newValues: { status: 'suspended', reason: PERSON_DELETED_REASON, person_id: personId },
      actorIp: input.actorIp ?? null,
    })
  }

  // The emergency account's person (owners only, above): a recovery row,
  // alerted by the caller after commit.
  const recoveryRow = acc
    ? await auditRecoveryAccountChange(db, actorId, 'recovery.person_deleted', acc.id, input.actorIp ?? null)
    : false

  const released = await releaseSeatsAtOffboarding(db, {
    orgId,
    contactIds: [personId],
    actor: { userId: actorId, ip: input.actorIp ?? null },
  })
  return { kind: 'deleted', released, suspendedAccountId: acc?.id ?? null, recoveryRow }
}
