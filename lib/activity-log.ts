import { pool } from '@/lib/db'

/**
 * The organisation's activity log: staff actions (audit_log) and MSP actions
 * (provider_action_log) in one list, newest first. Used by the Activity page
 * and by its CSV export, so both show the same thing.
 */
export async function fetchActivity(orgId: string, days: number, limit: number) {
  const result = await pool.query(`
      (
        SELECT
          id,
          actor_type,
          COALESCE(actor_name, 'System') as actor_name,
          COALESCE(actor_email, '') as actor_email,
          NULL as provider_name,
          action,
          action_category,
          entity_type,
          entity_id::text as entity_id,
          entity_name,
          changed_fields,
          success,
          actor_ip,
          created_at
        FROM audit_log
        WHERE organization_id = $1
          AND created_at >= NOW() - ($2 || ' days')::interval
      )
      UNION ALL
      (
        SELECT
          id,
          'provider_user' as actor_type,
          provider_user_name as actor_name,
          provider_user_email as actor_email,
          provider_name,
          action,
          scope_used as action_category,
          resource_type as entity_type,
          resource_id::text as entity_id,
          resource_name as entity_name,
          fields_modified as changed_fields,
          response_success as success,
          ip_address as actor_ip,
          started_at as created_at
        FROM provider_action_log
        WHERE organization_id = $1
          AND started_at >= NOW() - ($2 || ' days')::interval
      )
      ORDER BY created_at DESC
      LIMIT $3
    `, [orgId, days.toString(), limit])
  return result.rows
}

/** ?days= from the query string, kept to 1 day .. 10 years; default 7. */
export function clampDays(raw: string | null): number {
  const n = Number.parseInt(raw ?? '7', 10)
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 3650) : 7
}

export const CSV_COLUMNS = [
  'created_at', 'actor_type', 'actor_name', 'actor_email', 'provider_name', 'action', 'action_category',
  'entity_type', 'entity_id', 'entity_name', 'changed_fields', 'success', 'actor_ip',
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
