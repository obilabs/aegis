import { pool } from '@/lib/db'
import type { AuditLogQuery } from '@obilabs/core'

/**
 * The organisation's activity log: core audit_logs rows in core's auditLog
 * reply shape, newest first. Used by GET /api/v1/audit-logs (core
 * audit_logs.list) and by the CSV export, so both show the same thing.
 *
 * Names are never stored; core's read-time functions give them:
 * audit_log_actor_name() (an erased person reads "Deleted user", a personal
 * key its owner, a provider the person it reported, else its key's name),
 * audit_log_actor_email() (NULL once the person is erased),
 * audit_log_provider_name() (the key's name on a provider row, else NULL) and
 * audit_log_changed_fields(). MSP and vendor actions are ordinary rows with
 * actor_type 'provider'.
 */
export type ActivityFilters = Omit<AuditLogQuery, 'cursor' | 'limit'>

export const ACTIVITY_COLUMNS = `
  a.id, a.actor_type, a.actor_id,
  audit_log_actor_name(a) AS actor_name,
  audit_log_actor_email(a) AS actor_email,
  host(a.actor_ip) AS actor_ip,
  audit_log_provider_name(a) AS provider_name,
  a.action, a.action_category, a.target_type, a.target_id, a.target_name,
  a.changes_before, a.changes_after,
  audit_log_changed_fields(a) AS changed_fields,
  a.outcome, a.created_at, a.chain_seq, a.previous_hash, a.record_hash`

export async function fetchActivity(orgId: string, filters: ActivityFilters, limit: number, offset = 0) {
  const where: string[] = ['a.organization_id = $1']
  const values: unknown[] = [orgId]
  const add = (column: string, value: unknown, cast = '') => {
    values.push(value)
    where.push(`${column} $${values.length}${cast}`)
  }
  if (filters.from) add('a.created_at >=', filters.from, '::timestamptz')
  if (filters.to) add('a.created_at <', filters.to, '::timestamptz')
  if (filters.actor_type) add('a.actor_type =', filters.actor_type)
  if (filters.actor_id) add('a.actor_id =', filters.actor_id, '::uuid')
  if (filters.action) add('a.action =', filters.action)
  if (filters.target_type) add('a.target_type =', filters.target_type)
  if (filters.target_id) add('a.target_id =', filters.target_id)
  if (filters.outcome) add('a.outcome =', filters.outcome)
  values.push(limit, offset)
  const result = await pool.query(
    `SELECT ${ACTIVITY_COLUMNS}
       FROM audit_logs a
      WHERE ${where.join(' AND ')}
      ORDER BY a.created_at DESC, a.chain_seq DESC
      LIMIT $${values.length - 1} OFFSET $${values.length}`,
    values,
  )
  // chain_seq is a bigint, which pg returns as a string; core's reply has a number.
  return result.rows.map(r => ({ ...r, chain_seq: Number(r.chain_seq) }))
}

const DAY_MS = 24 * 60 * 60 * 1000

/** The start of the last `days` days, for the `from` filter. */
export function sinceDays(days: number, now = new Date()): string {
  return new Date(now.getTime() - days * DAY_MS).toISOString()
}

/** ?days= from the query string, kept to 1 day .. 10 years; default 7. */
export function clampDays(raw: string | null): number {
  const n = Number.parseInt(raw ?? '7', 10)
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 3650) : 7
}

export const CSV_COLUMNS = [
  'created_at', 'actor_type', 'actor_name', 'actor_email', 'provider_name', 'action', 'action_category',
  'target_type', 'target_id', 'target_name', 'changed_fields', 'outcome', 'actor_ip',
] as const

/**
 * One CSV cell. Quotes when needed, and prefixes a ' to anything a spreadsheet
 * would run as a formula (a name like "=HYPERLINK(...)" typed into a ticket).
 */
export function csvCell(value: unknown): string {
  if (value == null) return ''
  let s = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function toCsv(rows: Record<string, unknown>[]): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const r of rows) lines.push(CSV_COLUMNS.map(c => csvCell(r[c])).join(','))
  return lines.join('\r\n') + '\r\n'
}
