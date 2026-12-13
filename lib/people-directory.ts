/**
 * The people directory on the core tables (people, companies) plus their
 * Aegis side tables, read and written in the reply shapes the screens use.
 * Shared by the contact and company routes.
 *
 *   CONTACT_SELECT      one contact (people + aegis_person_details) in the reply shape
 *   COMPANY_SELECT      one company (companies + aegis_company_details + its site) in the reply shape
 *   jobTitleIdForName   the screens' free-text "title" -> a job title of the organization
 *   saveContactDetails  is_primary / is_technical / is_billing / is_vip -> aegis_person_details
 *   saveCompanyDetails  abbreviation, industry, ... -> aegis_company_details
 *   checkReportsTo      aegis_check_reports_to() before people.reports_to_id is written
 *   reportsToRefusal    its refusal as a 400 message
 */

import { contactTypeSql } from '@/lib/people-sql'
import { placeColumnsSql } from '@/lib/location-places'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

/**
 * One contact in the reply shape the screens use (field names as before the
 * core tables: phone, mobile, title, contact_type, is_vip, has_portal_access,
 * ...). Add `WHERE ...` on `p`.
 */
export const CONTACT_SELECT = `
  SELECT p.id, p.organization_id, p.first_name, p.last_name, p.preferred_name, p.pronouns, p.email,
         p.work_phone AS phone, p.mobile_phone AS mobile, jt.name AS title,
         ${contactTypeSql('p', 'co')} AS contact_type,
         p.company_id, p.location_id, p.department_id, p.job_title_id, p.employment_type_id,
         p.cost_center_id, p.reports_to_id, p.employee_id, p.start_date, p.end_date, p.notes,
         p.custom_fields, p.external_source, p.external_id,
         COALESCE(det.is_primary, false) AS is_primary,
         COALESCE(det.is_technical, false) AS is_technical,
         COALESCE(det.is_billing, false) AS is_billing,
         COALESCE(det.is_vip, false) AS is_vip,
         det.tags,
         COALESCE(det.legal_hold, false) AS legal_hold,
         EXISTS (SELECT 1 FROM accounts a WHERE a.person_id = p.id AND a.status <> 'deleted') AS has_portal_access,
         (p.deleted_at IS NOT NULL) AS is_deleted,
         (p.deleted_at IS NULL) AS is_active,
         p.deleted_at, p.created_at, p.updated_at, p.created_by,
         co.name AS company_name,
         dep.name AS department_name,
         jt.name AS job_title_name,
         loc.name AS location_name
    FROM people p
    LEFT JOIN companies co ON co.id = p.company_id
    LEFT JOIN aegis_person_details det ON det.person_id = p.id
    LEFT JOIN departments dep ON dep.id = p.department_id
    LEFT JOIN job_titles jt ON jt.id = p.job_title_id
    LEFT JOIN locations loc ON loc.id = p.location_id
`

/** The job title called `name` in this organization, created if there is none. Null for an empty name. */
export async function jobTitleIdForName(db: Db, orgId: string, name: string | null | undefined, createdBy: string | null): Promise<string | null> {
  const clean = (name ?? '').trim()
  if (!clean) return null
  const found = await db.query(
    'SELECT id FROM job_titles WHERE organization_id = $1 AND lower(name) = lower($2)',
    [orgId, clean],
  )
  if (found.rows[0]) return found.rows[0].id
  const made = await db.query(
    `INSERT INTO job_titles (organization_id, name, created_by) VALUES ($1, $2, $3)
     ON CONFLICT (organization_id, lower(name)) DO UPDATE SET name = job_titles.name
     RETURNING id`,
    [orgId, clean, createdBy],
  )
  return made.rows[0].id
}

export const CONTACT_DETAIL_FLAGS = ['is_primary', 'is_technical', 'is_billing', 'is_vip'] as const
export type ContactDetailFlags = Partial<Record<(typeof CONTACT_DETAIL_FLAGS)[number], boolean>>

/**
 * Upsert the given columns of a side table row keyed by `keyCol`; columns not
 * given (undefined) are left as they are, and nothing is written when none is.
 * Table and column names come from the constants in this file, never input.
 */
async function upsertSide(
  db: Db, table: string, keyCol: string, id: string,
  allowed: readonly string[], values: Record<string, unknown>,
): Promise<void> {
  const cols = allowed.filter(c => values[c] !== undefined)
  if (cols.length === 0) return
  await db.query(
    `INSERT INTO ${table} (${keyCol}, ${cols.join(', ')})
     VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(', ')})
     ON CONFLICT (${keyCol}) DO UPDATE SET ${cols.map(c => `${c} = EXCLUDED.${c}`).join(', ')}, updated_at = NOW()`,
    [id, ...cols.map(c => values[c] ?? null)],
  )
}

/** Upsert the flags that were given into aegis_person_details; the others are left as they are. */
export async function saveContactDetails(db: Db, personId: string, flags: ContactDetailFlags): Promise<void> {
  await upsertSide(db, 'aegis_person_details', 'person_id', personId, CONTACT_DETAIL_FLAGS, flags)
}

/**
 * Company types a request may name. 'internal' is listed only so the routes
 * can refuse it with a clear answer: your own organization is not a company.
 */
export const COMPANY_REQUEST_TYPES = ['internal', 'client', 'customer', 'vendor', 'partner', 'prospect'] as const
export const INTERNAL_COMPANY_REFUSAL =
  "Your own organization is not a company, so it can't be a company's type. Choose client, customer, prospect, vendor or partner."

/** Company fields kept by Aegis (aegis_company_details) that the company routes write. */
export const COMPANY_DETAIL_FIELDS = ['industry'] as const
export type CompanyDetails = Partial<Record<(typeof COMPANY_DETAIL_FIELDS)[number], string | null>>

/** Upsert the given company details; the others are left as they are. */
export async function saveCompanyDetails(db: Db, companyId: string, details: CompanyDetails): Promise<void> {
  await upsertSide(db, 'aegis_company_details', 'company_id', companyId, COMPANY_DETAIL_FIELDS, details)
}

/**
 * One company in the reply shape the screens use: `type` (core company_type),
 * `website`, the address of its site, `is_active`. Add `WHERE ...` on `c`.
 */
export const COMPANY_SELECT = `
  SELECT c.id, c.organization_id, c.name, c.company_type AS type, c.website_url AS website,
         c.email, c.phone, c.location_id,
         l.address_line1 AS address, l.address_line2 AS address2, l.postal_code AS zip,
         ${placeColumnsSql('l')},
         c.notes, c.custom_fields, c.external_source, c.external_id,
         d.abbreviation, d.tax_id, d.industry, d.employee_count, d.currency_code,
         d.support_phone, d.support_email, d.support_url, d.account_number,
         d.account_manager, d.account_manager_email, d.account_manager_phone, d.tags,
         (c.deleted_at IS NULL) AS is_active, c.deleted_at, c.created_at, c.updated_at, c.created_by
    FROM companies c
    LEFT JOIN aegis_company_details d ON d.company_id = c.id
    LEFT JOIN locations l ON l.id = c.location_id
`

/**
 * Check a manager before writing people.reports_to_id, in the same
 * transaction as the write: no self, no loop, a current person of the same
 * organization. Raises check_violation (constraint people_reports_to_check).
 */
export async function checkReportsTo(db: Db, personId: string | null, orgId: string, reportsToId: string | null): Promise<void> {
  if (!reportsToId) return
  await db.query('SELECT aegis_check_reports_to($1, $2, $3)', [personId, orgId, reportsToId])
}

/** The reporting-line refusal as a plain 400 message, or null for any other error. */
export function reportsToRefusal(error: unknown): string | null {
  const e = error as { code?: string; constraint?: string; message?: string }
  if (e?.code === '23514' && e?.constraint === 'people_reports_to_check') return e.message ?? 'That manager cannot be used'
  if (e?.code === '23514' && e?.constraint === 'people_not_own_manager') return 'A person cannot be their own manager'
  return null
}
