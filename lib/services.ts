/**
 * Services, their applications and licenses (migration 111).
 *
 *   Vendor (companies) > Service > Applications + Licenses > seats
 *
 * A service is what the organization uses (Microsoft 365, the payroll system):
 * cloud or internal, with a vendor, an owner and request handling. People ask
 * for its applications. Its licenses carry the cost and the seat count; who
 * holds a seat is a license_holder link from a contact (lib/item-links.ts),
 * so a seat is never stored twice. The service owner is a service_owner link.
 *
 * This module checks what the settings routes accept and reads the lists they
 * return. The routes check who may call them (staff read, admins write).
 */

import { pool } from '@/lib/db'
import { roleTrackedSql } from '@/lib/people-role-settings'
import { REQUEST_HANDLING, isRequestHandling, type RequestHandling } from '@/lib/request-routing'
import { BILLING_PERIODS, SERVICE_KINDS, type BillingPeriod, type ServiceKind } from '@/lib/services-display'

export * from '@/lib/services-display'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/** A checked input: the columns to write, or the message for the user. */
export type Parsed<T> = { ok: true; value: Partial<T> } | { ok: false; error: string }

export interface ServiceFields {
  name: string
  description: string | null
  kind: ServiceKind | null
  vendor_id: string | null
  request_handling: RequestHandling
  login_url: string | null
  notes: string | null
  is_active: boolean
}

export interface ApplicationFields {
  name: string
  description: string | null
  icon_url: string | null
  access_levels: string[]
  requires_approval: boolean
  approval_levels: number
  provisioning_notes: string | null
  is_active: boolean
}

export interface LicenseFields {
  name: string
  cost: number | null
  currency_code: string | null
  billing_period: BillingPeriod | null
  seat_count: number | null
  renews_on: string | null
  notes: string | null
  is_active: boolean
}

/** Empty strings and missing values become null; other values are trimmed text. */
function text(value: unknown, max?: number): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string') return undefined
  const t = value.trim()
  if (!t) return null
  return max ? t.slice(0, max) : t
}

type FieldRule = (value: unknown) => { ok: true; value: unknown } | { ok: false; error: string }

function parseWith<T>(body: unknown, rules: Record<keyof T, FieldRule>, required: (keyof T)[], creating: boolean): Parsed<T> {
  if (!body || typeof body !== 'object') return { ok: false, error: 'Send the fields as JSON' }
  const input = body as Record<string, unknown>
  if ('owner_id' in input) {
    return { ok: false, error: 'The owner is a person on the service: use its People section (role service_owner).' }
  }
  const out: Partial<T> = {}
  for (const key of Object.keys(rules) as (keyof T)[]) {
    if (input[key as string] === undefined) continue
    const r = rules[key](input[key as string])
    if (!r.ok) return r
    out[key] = r.value as T[keyof T]
  }
  if (creating) {
    for (const key of required) {
      if (out[key] === undefined || out[key] === null) return { ok: false, error: `${String(key).replace(/_/g, ' ')} is required` }
    }
  } else if (Object.keys(out).length === 0) {
    return { ok: false, error: 'Nothing to change' }
  }
  return { ok: true, value: out }
}

const name = (max: number): FieldRule => v => {
  const t = text(v, max)
  return t ? { ok: true, value: t } : { ok: false, error: 'Name is required' }
}
const optText = (max?: number): FieldRule => v => {
  const t = text(v, max)
  return t === undefined ? { ok: false, error: 'Expected text' } : { ok: true, value: t }
}
const bool: FieldRule = v => (typeof v === 'boolean' ? { ok: true, value: v } : { ok: false, error: 'Expected true or false' })

export function parseService(body: unknown, creating: boolean): Parsed<ServiceFields> {
  return parseWith<ServiceFields>(body, {
    name: name(255),
    description: optText(),
    kind: v => (v === null || v === '' ? { ok: true, value: null }
      : (SERVICE_KINDS as readonly unknown[]).includes(v) ? { ok: true, value: v }
      : { ok: false, error: `kind must be one of: ${SERVICE_KINDS.join(', ')}` }),
    vendor_id: v => (v === null || v === '' ? { ok: true, value: null }
      : isUuid(v) ? { ok: true, value: v.toLowerCase() } : { ok: false, error: 'vendor_id must be a company id' }),
    request_handling: v => (isRequestHandling(v) ? { ok: true, value: v }
      : { ok: false, error: `request_handling must be one of: ${REQUEST_HANDLING.join(', ')}` }),
    login_url: v => {
      const t = text(v, 2000)
      if (t === undefined) return { ok: false, error: 'Expected a URL' }
      if (t !== null && !/^https?:\/\/\S+$/i.test(t)) return { ok: false, error: 'The login URL must start with http:// or https://' }
      return { ok: true, value: t }
    },
    notes: optText(),
    is_active: bool,
  }, ['name'], creating)
}

export function parseApplication(body: unknown, creating: boolean): Parsed<ApplicationFields> {
  return parseWith<ApplicationFields>(body, {
    name: name(100),
    description: optText(),
    icon_url: optText(2000),
    access_levels: v => {
      if (!Array.isArray(v)) return { ok: false, error: 'access_levels must be a list' }
      const levels = [...new Set(v.map(x => (typeof x === 'string' ? x.trim() : '')).filter(Boolean))]
      return levels.length > 0 ? { ok: true, value: levels } : { ok: false, error: 'Give at least one access level' }
    },
    requires_approval: bool,
    approval_levels: v => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 10
      ? { ok: true, value: v } : { ok: false, error: 'approval_levels must be a whole number from 1 to 10' }),
    provisioning_notes: optText(),
    is_active: bool,
  }, ['name'], creating)
}

export function parseLicense(body: unknown, creating: boolean): Parsed<LicenseFields> {
  return parseWith<LicenseFields>(body, {
    name: name(255),
    // No cost is not a cost of zero: null stays null.
    cost: v => {
      if (v === null || v === '') return { ok: true, value: null }
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
      if (!Number.isFinite(n) || n < 0 || n >= 1e8) return { ok: false, error: 'Cost must be a number of 0 or more' }
      return { ok: true, value: Math.round(n * 100) / 100 }
    },
    currency_code: v => {
      const t = text(v)
      if (t === undefined) return { ok: false, error: 'Expected a currency code' }
      if (t !== null && !/^[A-Za-z]{3}$/.test(t)) return { ok: false, error: 'The currency is a three-letter code, such as USD or CAD' }
      return { ok: true, value: t ? t.toUpperCase() : null }
    },
    billing_period: v => (v === null || v === '' ? { ok: true, value: null }
      : (BILLING_PERIODS as readonly unknown[]).includes(v) ? { ok: true, value: v }
      : { ok: false, error: `billing_period must be one of: ${BILLING_PERIODS.join(', ')}` }),
    seat_count: v => {
      if (v === null || v === '') return { ok: true, value: null }
      const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
      return Number.isInteger(n) && n >= 0 && n <= 1_000_000
        ? { ok: true, value: n } : { ok: false, error: 'Seats must be a whole number of 0 or more, or empty when not counted' }
    },
    renews_on: v => {
      if (v === null || v === '') return { ok: true, value: null }
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
        ? { ok: true, value: v } : { ok: false, error: 'The renewal date is a date (YYYY-MM-DD)' }
    },
    notes: optText(),
    is_active: bool,
  }, ['name'], creating)
}

/** A vendor must be a company of this organization. */
export async function isOrgCompany(orgId: string, companyId: string): Promise<boolean> {
  const res = await pool.query('SELECT 1 FROM companies WHERE id = $1 AND organization_id = $2', [companyId, orgId])
  return res.rows.length > 0
}

/** The person holding the service_owner role, for lists (none while the role is turned off). */
const OWNER_JOIN = `
  LEFT JOIN LATERAL (
    SELECT c.id AS contact_id,
           COALESCE(NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email) AS name,
           COALESCE(c.is_deleted, false) AS former
      FROM item_links il
      JOIN contacts c ON c.id = il.a_id
      JOIN organizations org ON org.id = il.organization_id
     WHERE il.organization_id = s.organization_id AND il.b_type = 'service' AND il.b_id = s.id
       AND il.a_type = 'contact' AND il.role = 'service_owner'
       AND ${roleTrackedSql('org.settings', 'il.role')}
     LIMIT 1
  ) o ON true`

/** Seats held: license_holder links ('contact' < 'license', so the license is the b end). */
export const SEATS_USED = `(SELECT count(*)::int FROM item_links h
    WHERE h.organization_id = l.organization_id AND h.b_type = 'license' AND h.b_id = l.id
      AND h.a_type = 'contact' AND h.role = 'license_holder')`

const LICENSE_COLUMNS = `l.id, l.service_id, l.name, l.cost, l.currency_code, l.billing_period, l.seat_count,
  l.renews_on::text AS renews_on, l.notes, l.is_active, l.created_at, l.updated_at, ${SEATS_USED} AS seats_used`

const SERVICE_COLUMNS = `s.id, s.name, s.description, s.kind, s.vendor_id, v.name AS vendor_name,
  s.request_handling, s.login_url, s.notes, s.is_active, s.created_at, s.updated_at,
  o.contact_id AS owner_contact_id, o.name AS owner_name, o.former AS owner_is_former`

/** Every service of the organization with its applications and licenses. */
export async function listServices(orgId: string) {
  const [services, apps, licenses] = await Promise.all([
    pool.query(
      `SELECT ${SERVICE_COLUMNS}
         FROM services s
         LEFT JOIN companies v ON v.id = s.vendor_id
         ${OWNER_JOIN}
        WHERE s.organization_id = $1
        ORDER BY lower(s.name)`, [orgId]),
    pool.query(
      `SELECT id, service_id, name, is_active FROM applications
        WHERE organization_id = $1 ORDER BY lower(name)`, [orgId]),
    pool.query(
      `SELECT ${LICENSE_COLUMNS} FROM service_licenses l
        WHERE l.organization_id = $1 ORDER BY lower(l.name)`, [orgId]),
  ])
  return services.rows.map(s => ({
    ...s,
    applications: apps.rows.filter(a => a.service_id === s.id),
    licenses: licenses.rows.filter(l => l.service_id === s.id),
  }))
}

/** One service with its applications and licenses, or null. */
export async function getService(orgId: string, id: string) {
  if (!isUuid(id)) return null
  const res = await pool.query(
    `SELECT ${SERVICE_COLUMNS}
       FROM services s
       LEFT JOIN companies v ON v.id = s.vendor_id
       ${OWNER_JOIN}
      WHERE s.organization_id = $1 AND s.id = $2`, [orgId, id])
  const service = res.rows[0]
  if (!service) return null
  const [apps, licenses] = await Promise.all([
    pool.query(
      `SELECT id, service_id, name, description, icon_url, access_levels, requires_approval,
              approval_levels, provisioning_notes, is_active, created_at, updated_at
         FROM applications WHERE organization_id = $1 AND service_id = $2 ORDER BY lower(name)`, [orgId, id]),
    pool.query(
      `SELECT ${LICENSE_COLUMNS} FROM service_licenses l
        WHERE l.organization_id = $1 AND l.service_id = $2 ORDER BY lower(l.name)`, [orgId, id]),
  ])
  return { ...service, applications: apps.rows, licenses: licenses.rows }
}

/** One license with its service's name, or null. */
export async function getLicense(orgId: string, serviceId: string, id: string) {
  if (!isUuid(id) || !isUuid(serviceId)) return null
  const res = await pool.query(
    `SELECT ${LICENSE_COLUMNS}, s.name AS service_name
       FROM service_licenses l JOIN services s ON s.id = l.service_id
      WHERE l.organization_id = $1 AND l.service_id = $2 AND l.id = $3`, [orgId, serviceId, id])
  return res.rows[0] ?? null
}

/** A database refusal as a message, or null when it is something else. */
export function refusalMessage(error: unknown, what: string): { status: number; error: string } | null {
  const e = error as { code?: string; constraint?: string }
  if (e?.code === '23505') return { status: 409, error: `A ${what} with this name already exists` }
  if (e?.code === '23503') return { status: 400, error: 'That refers to something that does not exist' }
  if (e?.code === '23514') return { status: 400, error: `That value is not allowed (${e.constraint ?? 'check'})` }
  return null
}

/**
 * SET clause and values for an UPDATE of the given columns, starting at
 * parameter $start. Column names come from the parse functions above, never
 * from the request.
 */
export function setClause(fields: Record<string, unknown>, start: number): { sql: string; values: unknown[] } {
  const keys = Object.keys(fields)
  const values = keys.map(k => (k === 'access_levels' ? JSON.stringify(fields[k]) : fields[k]))
  const sql = [...keys.map((k, i) => `${k} = $${start + i}`), 'updated_at = now()'].join(', ')
  return { sql, values }
}
