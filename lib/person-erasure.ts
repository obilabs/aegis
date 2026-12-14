/**
 * Erasing a person: the one way their personal data leaves Aegis.
 *
 * Deleting a person is a soft delete (people.deleted_at). Erasing is what
 * Settings > Trash calls "permanently delete": the database function
 * `aegis_erase_person(person, actor)` (database/init.sql) removes the Aegis
 * rows that only mean something with the person there (group and team
 * memberships, KB contributor credit and grants, their links to other items,
 * their notifications, notes, tasks and preferences, ...), then calls core's
 * `erase_person`, which blanks the person, closes their account and writes
 * `person.erase` to audit_logs. Everything runs in the caller's transaction.
 *
 * Which tables are cleared lives only in that SQL function. This file holds
 * the other half of the decision: the references that are KEPT, because the
 * row is a record of something that happened and now names "Deleted user".
 * `person-erasure.test.ts` reads database/init.sql and fails when a foreign
 * key to people is neither cleared by aegis_erase_person nor listed here.
 */

/** A foreign key to people that erasure leaves in place, and why. */
export interface KeptPersonReference {
  table: string
  column: string
  /** Why the row stays. Read before changing one. */
  why: string
}

export const KEPT_PERSON_REFERENCES: readonly KeptPersonReference[] = [
  { table: 'tickets', column: 'contact_id', why: 'the ticket and its history are a record of work done' },
  { table: 'assets', column: 'contact_id', why: 'the asset exists and must stay inventoried' },
  { table: 'projects', column: 'contact_id', why: 'the project outlives its contact' },
  { table: 'ai_chat_sessions', column: 'contact_id', why: 'transcript of a conversation that happened' },
  { table: 'onboarding_requests', column: 'contact_id', why: 'record of a request that was processed' },
  { table: 'onboarding_requests', column: 'reports_to_id', why: 'record of who the new hire was to report to' },
  { table: 'service_requests', column: 'requester_id', why: 'the request and its approval decision are a record of work done' },
]

/** What aegis_erase_person returns. */
export interface ErasureResult {
  /** Rows removed per table by Aegis before core's erase_person ran. */
  removed: Record<string, number>
  /** The audit_logs row core wrote for the erasure. */
  audit_log_id: string | null
}

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

/**
 * Erase one soft-deleted person, on the caller's client and so inside the
 * caller's transaction. `actorAccountId` is the account doing it (an active
 * owner or admin, not the person themselves). Throws the database's refusal;
 * `erasureRefusal()` turns it into an answer for the caller.
 */
export async function erasePerson(db: Db, personId: string, actorAccountId: string): Promise<ErasureResult> {
  const res = await db.query('SELECT aegis_erase_person($1, $2) AS result', [personId, actorAccountId])
  const result = res.rows[0]?.result ?? {}
  return { removed: result.removed ?? {}, audit_log_id: result.audit_log_id ?? null }
}

/** A refusal from aegis_erase_person / erase_person, as a status and a plain message. */
export function erasureRefusal(error: unknown): { status: 403 | 404 | 409; message: string } | null {
  const e = error as { code?: string; constraint?: string; message?: string }
  const msg = e?.message ?? ''
  if (e?.constraint === 'aegis_person_legal_hold' || /legal hold/.test(msg)) {
    return { status: 409, message: 'This person is on legal hold and cannot be erased. Remove the hold first.' }
  }
  if (e?.code === 'P0002') return { status: 404, message: 'Contact not found' }
  if (/already erased/.test(msg)) return { status: 409, message: 'This person has already been erased.' }
  if (/delete the person before erasing/.test(msg)) {
    return { status: 409, message: 'Delete this person before erasing them.' }
  }
  if (/last owner/.test(msg)) {
    return { status: 409, message: 'This person is the last owner. Make someone else an owner first.' }
  }
  if (/erases themselves/.test(msg)) return { status: 403, message: 'You cannot erase yourself.' }
  if (/only an owner erases an owner/.test(msg)) return { status: 403, message: 'Only an owner can erase an owner.' }
  if (/only an owner erases the emergency account/.test(msg)) return { status: 403, message: 'Only an owner can erase the emergency account.' }
  if (e?.code === '42501') return { status: 403, message: 'Only an active owner or admin can erase a person.' }
  return null
}

/**
 * Put a person on legal hold, or take them off. The person row is locked
 * first, as aegis_erase_person locks it before reading the hold, so an
 * erasure running at the same moment waits for this and then sees the hold.
 * Returns the person (id, first_name, last_name, legal_hold), or no row.
 */
export async function setLegalHold(
  db: Db,
  personId: string,
  orgId: string,
  hold: boolean,
): Promise<Array<{ id: string; first_name: string | null; last_name: string | null; legal_hold: boolean }>> {
  const res = await db.query(
    `WITH p AS (
       SELECT id, first_name, last_name FROM people
        WHERE id = $1 AND organization_id = $2 AND erased_at IS NULL
        FOR UPDATE
     ), saved AS (
       INSERT INTO aegis_person_details (person_id, legal_hold)
       SELECT id, $3 FROM p
       ON CONFLICT (person_id) DO UPDATE SET legal_hold = EXCLUDED.legal_hold, updated_at = NOW()
       RETURNING person_id, legal_hold
     )
     SELECT p.id, p.first_name, p.last_name, saved.legal_hold
       FROM p JOIN saved ON saved.person_id = p.id`,
    [personId, orgId, hold],
  )
  return res.rows
}
