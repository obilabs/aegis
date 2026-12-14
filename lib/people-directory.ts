/**
 * A person's manager (people.reports_to_id), shared by the person routes
 * (/api/v1/people). The core reply shapes are in lib/directory-sql.ts.
 *
 *   checkReportsTo    aegis_check_reports_to() before people.reports_to_id is written
 *   reportsToRefusal  its refusal as a 400 message
 */

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

/**
 * Check a manager before writing people.reports_to_id, in the same
 * transaction as the write: no self, no loop, a current person of the same
 * organization. Raises check_violation (constraint people_reports_to_check).
 */
export async function checkReportsTo(db: Db, personId: string | null, orgId: string, reports_to_id: string | null): Promise<void> {
  if (!reports_to_id) return
  await db.query('SELECT aegis_check_reports_to($1, $2, $3)', [personId, orgId, reports_to_id])
}

/** The reporting-line refusal as a plain 400 message, or null for any other error. */
export function reportsToRefusal(error: unknown): string | null {
  const e = error as { code?: string; constraint?: string; message?: string }
  if (e?.code === '23514' && e?.constraint === 'people_reports_to_check') return e.message ?? 'That manager cannot be used'
  if (e?.code === '23514' && e?.constraint === 'people_not_own_manager') return 'A person cannot be their own manager'
  return null
}
