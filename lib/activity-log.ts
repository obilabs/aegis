import { pool } from '@/lib/db'

/**
 * The organisation's activity log: core audit_logs (staff, API keys, the
 * system) and MSP actions (provider_action_log) in one list, newest first.
 * Used by the Activity page and by its CSV export, so both show the same thing.
 *
 * Names come from the directory, never from the audit row: an account's
 * person through core's person_display_name(), so an erased person reads
 * "Deleted user" and their email is not shown. An API key row names the
 * person behind the key (a personal key's owner, or the person a vendor or
 * MTP pairing key named) and the key itself as provider_name.
 */
export async function fetchActivity(orgId: string, days: number, limit: number) {
  const result = await pool.query(`
      (
        SELECT
          a.id,
          a.actor_type,
          CASE
            WHEN a.actor_type = 'system' THEN 'System'
            WHEN p.id IS NOT NULL THEN person_display_name(p)
            ELSE COALESCE(NULLIF(a.actor_email, ''), k.name, 'Unknown')
          END AS actor_name,
          CASE WHEN p.erased_at IS NOT NULL THEN '' ELSE COALESCE(a.actor_email, '') END AS actor_email,
          CASE WHEN a.actor_type = 'api_key' THEN COALESCE(k.name, 'API key') END AS provider_name,
          a.action,
          a.action_category,
          a.target_type,
          a.target_id,
          a.target_name,
          CASE WHEN a.changes_before IS NOT NULL AND a.changes_after IS NOT NULL THEN
            ARRAY(SELECT f FROM jsonb_object_keys(a.changes_after - '_audit') f
                   WHERE a.changes_before -> f IS DISTINCT FROM a.changes_after -> f
                   ORDER BY f)
          END AS changed_fields,
          a.outcome,
          host(a.actor_ip) AS actor_ip,
          a.created_at
        FROM audit_logs a
        LEFT JOIN api_keys k ON a.actor_type = 'api_key' AND k.id = a.actor_id
        LEFT JOIN accounts ac ON ac.id = CASE
            WHEN a.actor_type = 'account' THEN a.actor_id
            WHEN a.actor_type = 'api_key' THEN COALESCE(
              CASE WHEN (a.changes_after -> '_audit' ->> 'acting_account_id') ~* '^[0-9a-f-]{36}$'
                   THEN (a.changes_after -> '_audit' ->> 'acting_account_id')::uuid END,
              k.account_id)
          END
        LEFT JOIN people p ON p.id = ac.person_id
        WHERE a.organization_id = $1
          AND a.created_at >= NOW() - ($2 || ' days')::interval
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
          resource_type as target_type,
          resource_id::text as target_id,
          resource_name as target_name,
          fields_modified as changed_fields,
          CASE WHEN response_success IS FALSE THEN 'failure' ELSE 'success' END as outcome,
          ip_address::text as actor_ip,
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
