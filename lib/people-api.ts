/**
 * Shared by /api/v1/people and /api/v1/people/[id] (core people.*).
 *
 * Who may call: reading needs people:read (a session's role or a key's
 * scope, requireScope); creating and changing need people:write and deleting
 * people:delete, from a browser session. `account_id` in the reply is filled
 * only for a caller who also holds accounts:read (lib/directory-sql.ts).
 */
import { hasPermission, type AegisPermission } from '@obilabs/core'
import type { NextResponse } from 'next/server'
import { badRequest, conflict } from '@/lib/api-reply'
import { personSelect } from '@/lib/directory-sql'
import { reportsToRefusal } from '@/lib/people-directory'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

/** May this caller see whether a person has an account? */
export function seesAccounts(permissions: readonly AegisPermission[] | readonly string[]): boolean {
  return hasPermission(permissions as AegisPermission[], 'accounts:read')
}

/** One person of the organization in core's shape, or null. */
export async function loadPerson(db: Db, id: string, orgId: string, showAccount: boolean): Promise<Record<string, unknown> | null> {
  const r = await db.query(`${personSelect({ showAccount })} WHERE p.id = $1 AND p.organization_id = $2`, [id, orgId])
  return r.rows[0] ?? null
}

/** The people columns a core person body may write (names match the columns). */
const PERSON_COLUMNS = [
  'person_type', 'first_name', 'last_name', 'preferred_name', 'pronouns', 'email', 'work_phone', 'mobile_phone',
  'photo_url', 'company_id', 'job_title_id', 'department_id', 'location_id', 'employment_type_id', 'cost_center_id',
  'reports_to_id', 'is_vip', 'is_primary_contact', 'is_technical_contact', 'is_billing_contact', 'tags',
  'employee_id', 'start_date', 'end_date', 'notes', 'custom_fields',
] as const

const TRIMMED = new Set(['first_name', 'last_name', 'preferred_name', 'pronouns', 'email', 'work_phone', 'mobile_phone',
  'photo_url', 'employee_id', 'notes'])

/** The body's fields as column/value pairs: text trimmed (blank is null), tags trimmed and de-duplicated. */
export function personColumns(body: Record<string, unknown>): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = []
  for (const col of PERSON_COLUMNS) {
    let v = body[col]
    if (v === undefined) continue
    if (TRIMMED.has(col) && typeof v === 'string') v = v.trim() || null
    if (col === 'email' && typeof v === 'string') v = v.toLowerCase()
    if (col === 'tags' && Array.isArray(v)) v = [...new Set(v.map(t => String(t).trim()).filter(Boolean))]
    if (col === 'custom_fields') v = JSON.stringify(v)
    out.push([col, v])
  }
  return out
}

/** A database refusal of a person write as a reply, or null for any other error. */
export function personWriteRefusal(error: unknown): NextResponse | null {
  const refused = reportsToRefusal(error)
  if (refused) return badRequest(refused)
  const e = error as { code?: string; constraint?: string }
  if (e?.code === '23505') return conflict('A person with this email already exists')
  if (e?.code === '23503') return badRequest('A company, department, job title, location or other reference does not exist in this organization')
  if (e?.code === '23514') return badRequest(`The person does not pass the check ${e.constraint ?? ''}`.trim())
  return null
}
