/**
 * Shared by /api/v1/companies (core companies.*). Staff read and write
 * companies, as before; the address of a company is its site (core
 * locations), read and written through /api/v1/companies/{id}/address.
 */
import type { NextResponse } from 'next/server'
import { badRequest, conflict } from '@/lib/api-reply'
import { COMPANY_SELECT } from '@/lib/directory-sql'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

export async function loadCompany(db: Db, id: string, orgId: string): Promise<Record<string, unknown> | null> {
  const r = await db.query(`${COMPANY_SELECT} WHERE c.id = $1 AND c.organization_id = $2`, [id, orgId])
  return r.rows[0] ?? null
}

const COMPANY_COLUMNS = [
  'name', 'company_type', 'website_url', 'email', 'phone', 'location_id', 'tags', 'abbreviation', 'industry',
  'support_email', 'support_phone', 'support_url', 'account_number', 'account_manager_id', 'notes', 'custom_fields',
] as const
const TRIMMED = new Set(['name', 'website_url', 'email', 'phone', 'abbreviation', 'industry', 'support_email',
  'support_phone', 'support_url', 'account_number', 'notes'])

/** The body's fields as column/value pairs: text trimmed (blank is null), tags trimmed and de-duplicated. */
export function companyColumns(body: Record<string, unknown>): Array<[string, unknown]> {
  const out: Array<[string, unknown]> = []
  for (const col of COMPANY_COLUMNS) {
    let v = body[col]
    if (v === undefined) continue
    if (TRIMMED.has(col) && typeof v === 'string') v = v.trim() || null
    if (col === 'tags' && Array.isArray(v)) v = [...new Set(v.map(t => String(t).trim()).filter(Boolean))]
    if (col === 'custom_fields') v = JSON.stringify(v)
    out.push([col, v])
  }
  return out
}

/** The account manager must be a current person of the organization. */
export async function accountManagerProblem(db: Db, orgId: string, personId: string | null | undefined): Promise<string | null> {
  if (!personId) return null
  const r = await db.query(
    `SELECT 1 FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`, [personId, orgId])
  return r.rows.length ? null : 'Choose a current person as the account manager'
}

export function companyWriteRefusal(error: unknown): NextResponse | null {
  const e = error as { code?: string; constraint?: string }
  if (e?.code === '23505') return conflict('A company with this name already exists')
  if (e?.code === '23503') return badRequest('A location or person named here does not exist in this organization')
  if (e?.code === '23514') return badRequest(`The company does not pass the check ${e.constraint ?? ''}`.trim())
  return null
}
