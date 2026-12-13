/**
 * Audit-log chain verification (D-058).
 *
 * The hash is computed ONLY in the database: core's `audit_logs` BEFORE INSERT
 * trigger (`audit_logs_canonical_payload_v1`). There is deliberately no
 * TypeScript hash implementation here; the database is the single source of
 * truth and this module only asks it the question.
 */

import { auditChainCheck, type AuditChainCheck } from '@obilabs/core'
import { pool } from '@/lib/db'

/**
 * Walk the whole audit_logs hash chain (core's verify_audit_logs_chain()) and
 * report the first break. Shape: core's `auditChainCheck`.
 */
export async function verifyAuditChain(): Promise<AuditChainCheck> {
  const result = await pool.query('SELECT * FROM verify_audit_logs_chain()')
  const row = result.rows[0]

  // The function always returns exactly one row; treat its absence as a
  // failure rather than reporting a clean chain we never checked.
  if (!row) {
    throw new Error('verify_audit_logs_chain() returned no row')
  }

  return auditChainCheck.parse({
    ok: row.ok === true,
    checked_rows: Number(row.checked_rows ?? 0),
    first_break_id: row.first_break_id ?? null,
    first_break_seq: row.first_break_seq === null || row.first_break_seq === undefined ? null : Number(row.first_break_seq),
    first_break_reason: row.first_break_reason ?? null,
  })
}
