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
import { addLink, removeLinks, type LinkActor, type Queryable } from '@/lib/item-links'
import { roleTrackedSql } from '@/lib/people-role-settings'
import {
  APPROVAL_CHAINS, REQUEST_HANDLING, ROUTING_COLUMNS, ROUTING_JOIN, isApprovalChain, isRequestHandling, routingFromRow,
  type ApprovalChain, type RequestHandling,
} from '@/lib/request-routing'
import { RETIRED_ASSET_STATUSES as RETIRED_STATUSES, isRetiredAssetStatus as isRetiredStatus } from '@/lib/asset-schema'
import { DEVICE_LICENSE_ROLE } from '@/lib/item-types'
import {
  BILLING_PERIODS, DEFAULT_SEAT_UNIT, MANUAL_SOURCE, LICENSE_HOLDER_KINDS, SYNC_FILLED_LICENSE_FIELDS, syncFilledMessage, RELEASED_AT_OFFBOARDING, RELEASED_WHEN_ASSET_RETIRED, SEAT_LIMITS, SERVICE_KINDS,
  DEVICE_LICENSES_NOT_REQUESTED, isFull, noFreeSeatMessage,
  type BillingPeriod, type DeviceSeat, type HeldSeat, type LicenseHolderKind, type SeatLimit, type ServiceKind,
} from '@/lib/services-display'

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
  /** Who approves; null uses the organization default (migration 115). */
  approval_chain: ApprovalChain | null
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
  seat_limit: SeatLimit
  seat_count: number | null
  assigned_to: LicenseHolderKind
  seat_unit: string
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
    approval_chain: v => (v === null || v === '' ? { ok: true, value: null }
      : isApprovalChain(v) ? { ok: true, value: v }
      : { ok: false, error: `approval_chain must be empty (the organization default) or one of: ${APPROVAL_CHAINS.join(', ')}` }),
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

/**
 * A license's seat count and its kind, made to agree (the CHECK of migration
 * 113): a number means fixed; Unlimited and "not entered" carry no number.
 * With only a number sent, the kind follows it (empty: not entered). Both are
 * always written together.
 */
function seatRules(v: Partial<LicenseFields>, creating: boolean): Parsed<LicenseFields> {
  const out = { ...v }
  if (out.seat_limit === undefined && out.seat_count === undefined) {
    if (creating) { out.seat_limit = 'not_entered'; out.seat_count = null }
    return { ok: true, value: out }
  }
  if (out.seat_limit === undefined) out.seat_limit = out.seat_count === null || out.seat_count === undefined ? 'not_entered' : 'fixed'
  if (out.seat_limit === 'fixed') {
    if (out.seat_count === null || out.seat_count === undefined) {
      return { ok: false, error: 'Enter the number of seats, or tick Unlimited' }
    }
  } else {
    if (out.seat_count !== null && out.seat_count !== undefined) {
      return {
        ok: false,
        error: out.seat_limit === 'unlimited'
          ? 'An unlimited license has no number of seats: clear the number or untick Unlimited'
          : 'A seat count that is not entered has no number',
      }
    }
    out.seat_count = null
  }
  return { ok: true, value: out }
}

export function parseLicense(body: unknown, creating: boolean): Parsed<LicenseFields> {
  const parsed = parseWith<LicenseFields>(body, {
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
        ? { ok: true, value: n } : { ok: false, error: 'Seats must be a whole number of 0 or more, or empty' }
    },
    // Empty: follow the number (fixed when there is one, otherwise not entered).
    seat_limit: v => (v === null || v === '' ? { ok: true, value: undefined }
      : (SEAT_LIMITS as readonly unknown[]).includes(v) ? { ok: true, value: v }
      : { ok: false, error: `seat_limit must be one of: ${SEAT_LIMITS.join(', ')}` }),
    assigned_to: v => ((LICENSE_HOLDER_KINDS as readonly unknown[]).includes(v) ? { ok: true, value: v }
      : { ok: false, error: `assigned_to must be one of: ${LICENSE_HOLDER_KINDS.join(', ')}` }),
    // What one seat counts; empty is the default (seat). The vendor's word is data.
    seat_unit: v => {
      if (v === null || v === '') return { ok: true, value: DEFAULT_SEAT_UNIT }
      const t = typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s-]+/g, '_') : ''
      return /^[a-z][a-z0-9_]{0,29}$/.test(t)
        ? { ok: true, value: t } : { ok: false, error: 'The seat unit is one word, such as seat, device or employee' }
    },
    renews_on: v => {
      if (v === null || v === '') return { ok: true, value: null }
      return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
        ? { ok: true, value: v } : { ok: false, error: 'The renewal date is a date (YYYY-MM-DD)' }
    },
    notes: optText(),
    is_active: bool,
  }, ['name'], creating)
  return parsed.ok ? seatRules(parsed.value, creating) : parsed
}

/** A vendor must be a company of this organization. */
export async function isOrgCompany(orgId: string, companyId: string): Promise<boolean> {
  const res = await pool.query('SELECT 1 FROM companies WHERE id = $1 AND organization_id = $2', [companyId, orgId])
  return res.rows.length > 0
}

/** The person holding the service_owner role, for lists (none while the role is turned off). */
const OWNER_JOIN = `
  LEFT JOIN LATERAL (
    SELECT c.id AS contact_id, person_display_name(c) AS name, (c.deleted_at IS NOT NULL) AS former
      FROM item_links il
      JOIN people c ON c.id = il.a_id
      LEFT JOIN aegis_organization_details org ON org.organization_id = il.organization_id
     WHERE il.organization_id = s.organization_id AND il.b_type = 'service' AND il.b_id = s.id
       AND il.a_type = 'contact' AND il.role = 'service_owner'
       AND ${roleTrackedSql('org.settings', 'il.role')}
     LIMIT 1
  ) o ON true`

/**
 * Seats held, by the license's kind (migration 113): license_holder links
 * from contacts for a people license, device_license links from assets for a
 * device license ('asset' and 'contact' < 'license', so the license is the b
 * end). The one place seats used is counted.
 */
export const SEATS_USED = `(SELECT count(*)::int FROM item_links h
    WHERE h.organization_id = l.organization_id AND h.b_type = 'license' AND h.b_id = l.id
      AND ((l.assigned_to = 'people' AND h.a_type = 'contact' AND h.role = 'license_holder')
        OR (l.assigned_to = 'devices' AND h.a_type = 'asset' AND h.role = '${DEVICE_LICENSE_ROLE}')))`

const LICENSE_COLUMNS = `l.id, l.service_id, l.name, l.cost, l.currency_code, l.billing_period, l.seat_limit, l.seat_count, l.seat_unit,
  l.assigned_to, l.renews_on::text AS renews_on, l.notes, l.is_active, l.source, l.external_id, l.last_synced_at,
  l.created_at, l.updated_at, ${SEATS_USED} AS seats_used`

const SERVICE_COLUMNS = `s.id, s.name, s.description, s.kind, s.vendor_id, v.name AS vendor_name,
  s.request_handling, s.approval_chain, s.login_url, s.notes, s.is_active, s.created_at, s.updated_at,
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
      `SELECT ${LICENSE_COLUMNS} FROM licenses l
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
      `SELECT ${LICENSE_COLUMNS} FROM licenses l
        WHERE l.organization_id = $1 AND l.service_id = $2 ORDER BY lower(l.name)`, [orgId, id]),
  ])
  return { ...service, applications: apps.rows, licenses: licenses.rows }
}

/** One license with its service's name, or null. */
export async function getLicense(orgId: string, serviceId: string, id: string) {
  if (!isUuid(id) || !isUuid(serviceId)) return null
  const res = await pool.query(
    `SELECT ${LICENSE_COLUMNS}, s.name AS service_name
       FROM licenses l JOIN services s ON s.id = l.service_id
      WHERE l.organization_id = $1 AND l.service_id = $2 AND l.id = $3`, [orgId, serviceId, id])
  return res.rows[0] ?? null
}

/** Said when assigned_to is changed on a license that has holders. */
export const HOLDERS_KIND_LOCKED =
  'Take back every seat before changing whether people or devices hold this license'

/** Whether anyone (a person or a device) holds a seat of the license. */
export async function licenseHasHolders(orgId: string, licenseId: string, db: Queryable = pool): Promise<boolean> {
  if (!isUuid(licenseId)) return false
  const res = await db.query(
    `SELECT 1 FROM item_links
      WHERE organization_id = $1 AND b_type = 'license' AND b_id = $2
        AND role IN ('license_holder', '${DEVICE_LICENSE_ROLE}') LIMIT 1`,
    [orgId, licenseId],
  )
  return res.rows.length > 0
}

/**
 * The sync-filled fields a change would touch on a license an integration
 * created (read-only for a person; the database refuses them too). Empty for
 * a license a person entered.
 */
export function syncFilledChanges(license: { source: string }, change: Record<string, unknown>): string[] {
  if (license.source === MANUAL_SOURCE) return []
  return SYNC_FILLED_LICENSE_FIELDS.filter(k => change[k] !== undefined)
}

/** A database refusal as a message, or null when it is something else. */
export function refusalMessage(error: unknown, what: string): { status: number; error: string } | null {
  const e = error as { code?: string; constraint?: string; message?: string }
  // licenses_sync_rule() / item_links_sync_rule(): what a sync fills, or what a person entered.
  if (e?.code === '42501' && /^(licenses|item_links): /.test(e.message ?? '')) {
    const source = /^licenses: (\w+) fills/.exec(e.message ?? '')?.[1]
    return { status: 409, error: source ? syncFilledMessage(source) : 'A sync may only change what it created' }
  }
  if (e?.code === '23000' && e.message?.startsWith('licenses: ')) return { status: 409, error: HOLDERS_KIND_LOCKED }
  if (e?.code === '23514' && e.constraint === 'licenses_seat_limit_count_check') {
    return { status: 400, error: 'A number of seats goes with a fixed seat count only' }
  }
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

// ---------------------------------------------------------------------------
// Seats (Requesting, migration 112). A seat is a license_holder link from a
// contact to a license; seats used is SEATS_USED and seats free is
// seatsFree() over it. Nothing here stores a count.
// ---------------------------------------------------------------------------

/** Seats a person holds on any license of one service, by license name. */
export async function seatsHeldOnService(
  orgId: string,
  contactId: string,
  serviceId: string,
  db: Queryable = pool,
): Promise<HeldSeat[]> {
  if (!isUuid(contactId) || !isUuid(serviceId)) return []
  const res = await db.query(
    `SELECT l.id AS license_id, l.name AS license_name, s.id AS service_id, s.name AS service_name
       FROM item_links il
       JOIN licenses l ON l.id = il.b_id AND l.organization_id = il.organization_id
       JOIN services s ON s.id = l.service_id
      WHERE il.organization_id = $1 AND il.a_type = 'contact' AND il.a_id = $2
        AND il.b_type = 'license' AND il.role = 'license_holder' AND l.service_id = $3
      ORDER BY lower(l.name)`,
    [orgId, contactId, serviceId],
  )
  return res.rows
}

export interface SeatOption { id: string; name: string; seat_limit: SeatLimit; seat_count: number | null; seats_used: number }

/**
 * The active people licenses of a service, with seats used, for choosing one
 * to give a request's seat on (requests are by person, so device licenses are
 * not offered), and how many active device licenses were left out.
 */
export async function seatOptions(
  orgId: string, serviceId: string, db: Queryable = pool,
): Promise<{ options: SeatOption[]; deviceLicenses: number }> {
  if (!isUuid(serviceId)) return { options: [], deviceLicenses: 0 }
  const res = await db.query(
    `SELECT l.id, l.name, l.seat_limit, l.seat_count, l.assigned_to, ${SEATS_USED} AS seats_used
       FROM licenses l
      WHERE l.organization_id = $1 AND l.service_id = $2 AND l.is_active = true
      ORDER BY lower(l.name)`,
    [orgId, serviceId],
  )
  const options = res.rows.filter(r => r.assigned_to !== 'devices')
    .map(({ assigned_to: _kind, ...r }) => r as SeatOption)
  return { options, deviceLicenses: res.rows.length - options.length }
}

export type GiveSeatResult =
  | { ok: true; license: SeatOption; serviceName: string }
  | { ok: false; status: number; error: string; needsConfirm?: true }

/**
 * IT gives the requester a seat on one license of the request's service: a
 * license_holder link (audited with the actor and the request) and the
 * license recorded on the request, in one transaction. Refused when the
 * person already holds that license, when the request already has a seat or
 * is not approved, or when the license is not an active license of the
 * service. With no seat free it needs `confirmNoFreeSeat` (they may have
 * bought one); it is never blocked outright. The caller checks that the user
 * is IT (isIt in lib/request-routing.ts).
 */
export async function giveSeat(input: {
  orgId: string
  requestId: string
  licenseId: unknown
  confirmNoFreeSeat?: boolean
  actor: { userId: string; ip?: string | null }
}): Promise<GiveSeatResult> {
  const { orgId, requestId, actor } = input
  if (!isUuid(requestId)) return { ok: false, status: 404, error: 'Request not found' }
  if (!isUuid(input.licenseId)) return { ok: false, status: 400, error: 'Choose a license' }
  const licenseId = input.licenseId.toLowerCase()

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const found = await client.query(
      `SELECT sr.id, sr.request_number, sr.status, sr.requester_id, sr.license_id,
              COALESCE(NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email) AS requester_name,
              (c.deleted_at IS NOT NULL) AS requester_deleted,
              ${ROUTING_COLUMNS}
         FROM service_requests sr
         JOIN catalog_items ci ON ci.id = sr.catalog_item_id
         LEFT JOIN people c ON c.id = sr.requester_id
         ${ROUTING_JOIN}
        WHERE sr.id = $1 AND sr.organization_id = $2
          FOR UPDATE OF sr`,
      [requestId, orgId],
    )
    const row = found.rows[0]
    const refuse = async (status: number, error: string, needsConfirm?: true): Promise<GiveSeatResult> => {
      await client.query('ROLLBACK')
      return needsConfirm ? { ok: false, status, error, needsConfirm } : { ok: false, status, error }
    }
    if (!row) return refuse(404, 'Request not found')
    const routing = routingFromRow(row)
    if (!routing.serviceId) return refuse(400, 'This request is not for an application, so there is no license to give')
    if (row.status !== 'approved' && row.status !== 'fulfilled') return refuse(409, 'Give a seat once the request is approved')
    if (row.license_id) return refuse(409, 'A seat was already given for this request')
    if (row.requester_deleted) return refuse(409, `${row.requester_name || 'The requester'} has left; no seat given`)

    // Lock the license so two people giving its last seat see each other.
    const lic = await client.query(
      `SELECT l.id, l.name, l.seat_limit, l.seat_count, l.assigned_to, ${SEATS_USED} AS seats_used
         FROM licenses l
        WHERE l.organization_id = $1 AND l.service_id = $2 AND l.id = $3 AND l.is_active = true
          FOR UPDATE OF l`,
      [orgId, routing.serviceId, licenseId],
    )
    const { assigned_to: kind, ...license } = lic.rows[0] ?? {}
    if (!license.id) return refuse(400, `Choose an active license of ${routing.serviceName ?? 'the service'}`)
    if (kind === 'devices') return refuse(400, `${license.name} is held by devices. ${DEVICE_LICENSES_NOT_REQUESTED}.`)

    const held = await seatsHeldOnService(orgId, row.requester_id, routing.serviceId, client)
    if (held.some(s => s.license_id === license.id)) {
      return refuse(409, `${row.requester_name || 'This person'} already holds ${license.name}`)
    }
    if (isFull(license as SeatOption) && input.confirmNoFreeSeat !== true) {
      return refuse(409, noFreeSeatMessage(license.name), true)
    }

    const linkActor: LinkActor = { userId: actor.userId, ip: actor.ip, reason: `given for request #${row.request_number}` }
    const linkId = await addLink(
      { orgId, from: { type: 'contact', id: row.requester_id }, to: { type: 'license', id: license.id }, role: 'license_holder', actor: linkActor },
      client,
    )
    if (!linkId) return refuse(409, `${row.requester_name || 'This person'} already holds ${license.name}`)

    await client.query(
      `UPDATE service_requests
          SET license_id = $1, seat_given_at = now(), seat_given_by = $2, updated_at = now()
        WHERE id = $3 AND organization_id = $4`,
      [license.id, actor.userId, requestId, orgId],
    )
    await client.query('COMMIT')
    return {
      ok: true,
      license: { ...(license as SeatOption), seats_used: license.seats_used + 1 },
      serviceName: routing.serviceName ?? '',
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

/**
 * Give back every seat these people hold, at offboarding: called by every
 * path that soft-deletes a person or suspends an account, on the
 * caller's client so it commits or fails with the deactivation. Each removed
 * link is audited with the actor and the reason "released at offboarding".
 * Restoring the person later does not give the seats back. Returns what was
 * released, for the "Released N seats: ..." message.
 *
 * lib/seat-release-guard.test.ts fails when a route that sets
 * people.deleted_at or suspends an account does not call this.
 */
export async function releaseSeatsAtOffboarding(
  db: Queryable,
  input: { orgId: string; contactIds: (string | null | undefined)[]; actor?: { userId?: string | null; ip?: string | null } },
): Promise<HeldSeat[]> {
  const ids = [...new Set(input.contactIds.filter((id): id is string => isUuid(id)).map(id => id.toLowerCase()))]
  if (ids.length === 0) return []
  const res = await db.query(
    `SELECT il.a_id AS contact_id, l.id AS license_id, l.name AS license_name,
            s.id AS service_id, s.name AS service_name
       FROM item_links il
       JOIN licenses l ON l.id = il.b_id AND l.organization_id = il.organization_id
       JOIN services s ON s.id = l.service_id
      WHERE il.organization_id = $1 AND il.a_type = 'contact' AND il.a_id = ANY($2::uuid[])
        AND il.b_type = 'license' AND il.role = 'license_holder'
      ORDER BY lower(s.name), lower(l.name)`,
    [input.orgId, ids],
  )
  const actor: LinkActor = { userId: input.actor?.userId, ip: input.actor?.ip, reason: RELEASED_AT_OFFBOARDING }
  const released: HeldSeat[] = []
  for (const r of res.rows) {
    const n = await removeLinks(
      { orgId: input.orgId, from: { type: 'contact', id: r.contact_id }, to: { type: 'license', id: r.license_id }, role: 'license_holder', actor },
      db,
    )
    if (n > 0) {
      released.push({ license_id: r.license_id, license_name: r.license_name, service_id: r.service_id, service_name: r.service_name })
    }
  }
  return released
}

// ---------------------------------------------------------------------------
// Device seats (migration 113). A license whose assigned_to is 'devices' is
// held by assets: each seat is a device_license link from an asset to the
// license, counted by SEATS_USED like any other seat.
// ---------------------------------------------------------------------------


export interface DeviceHolder {
  asset_id: string
  name: string
  asset_tag: string | null
  status: string | null
  /** Deleted (soft) or retired: shown, not counted as in use. */
  former: boolean
}

/** The assets holding a device license, by name. */
export async function listDeviceSeats(orgId: string, licenseId: string, db: Queryable = pool): Promise<DeviceHolder[]> {
  if (!isUuid(licenseId)) return []
  const res = await db.query(
    `SELECT a.id AS asset_id, a.name, a.asset_tag, a.status,
            (a.deleted_at IS NOT NULL OR a.status = ANY($3::text[])) AS former
       FROM item_links il
       JOIN assets a ON a.id = il.a_id AND a.organization_id = il.organization_id
      WHERE il.organization_id = $1 AND il.b_type = 'license' AND il.b_id = $2
        AND il.a_type = 'asset' AND il.role = '${DEVICE_LICENSE_ROLE}'
      ORDER BY lower(a.name), a.id`,
    [orgId, licenseId, [...RETIRED_STATUSES]],
  )
  return res.rows
}

export type DeviceSeatResult =
  | { ok: true; license: SeatOption }
  | { ok: false; status: number; error: string; needsConfirm?: true }

/**
 * Give an asset a seat on a device license: a device_license link, audited
 * with the actor. Refused for a license held by people, an asset that is
 * deleted or retired, or one that already holds it. With no seat free it
 * needs `confirmNoFreeSeat`, as for people. The caller checks the user is an
 * admin.
 */
export async function giveDeviceSeat(input: {
  orgId: string
  serviceId: string
  licenseId: string
  assetId: unknown
  confirmNoFreeSeat?: boolean
  actor: { userId: string; ip?: string | null }
}): Promise<DeviceSeatResult> {
  const { orgId, actor } = input
  if (!isUuid(input.serviceId) || !isUuid(input.licenseId)) return { ok: false, status: 404, error: 'License not found' }
  if (!isUuid(input.assetId)) return { ok: false, status: 400, error: 'Choose an asset' }
  const assetId = input.assetId.toLowerCase()
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const refuse = async (status: number, error: string, needsConfirm?: true): Promise<DeviceSeatResult> => {
      await client.query('ROLLBACK')
      return needsConfirm ? { ok: false, status, error, needsConfirm } : { ok: false, status, error }
    }
    const lic = await client.query(
      `SELECT l.id, l.name, l.seat_limit, l.seat_count, l.assigned_to, l.is_active, ${SEATS_USED} AS seats_used
         FROM licenses l
        WHERE l.organization_id = $1 AND l.service_id = $2 AND l.id = $3
          FOR UPDATE OF l`,
      [orgId, input.serviceId, input.licenseId],
    )
    const { assigned_to: kind, is_active: active, ...license } = lic.rows[0] ?? {}
    if (!license.id) return refuse(404, 'License not found')
    if (kind !== 'devices') return refuse(400, `${license.name} is held by people: give it to a person in its Seats panel`)
    if (!active) return refuse(409, `${license.name} is inactive`)
    const asset = await client.query(
      `SELECT name, status, (deleted_at IS NOT NULL) AS deleted FROM assets WHERE id = $1 AND organization_id = $2`,
      [assetId, orgId],
    )
    const a = asset.rows[0]
    if (!a || a.deleted) return refuse(400, 'Asset not found')
    if (isRetiredStatus(a.status)) return refuse(409, `${a.name} is ${a.status}; a retired asset does not take a license`)
    if (isFull(license as SeatOption) && input.confirmNoFreeSeat !== true) {
      return refuse(409, noFreeSeatMessage(license.name), true)
    }
    const linkId = await addLink(
      { orgId, from: { type: 'asset', id: assetId }, to: { type: 'license', id: license.id }, role: DEVICE_LICENSE_ROLE,
        actor: { userId: actor.userId, ip: actor.ip } },
      client,
    )
    if (!linkId) return refuse(409, `${a.name} already holds ${license.name}`)
    await client.query('COMMIT')
    return { ok: true, license: { ...(license as SeatOption), seats_used: license.seats_used + 1 } }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}

/** Take a device seat back from an asset. Returns whether a seat was removed. */
export async function takeBackDeviceSeat(input: {
  orgId: string
  licenseId: string
  assetId: unknown
  actor: { userId: string; ip?: string | null }
}): Promise<boolean> {
  if (!isUuid(input.licenseId) || !isUuid(input.assetId)) return false
  const n = await removeLinks({
    orgId: input.orgId, from: { type: 'asset', id: input.assetId }, to: { type: 'license', id: input.licenseId },
    role: DEVICE_LICENSE_ROLE, actor: { userId: input.actor.userId, ip: input.actor.ip },
  })
  return n > 0
}

/**
 * Give back every device seat these assets hold, when they are retired
 * (RETIRED_ASSET_STATUSES) or deleted: called by every path that does so, on
 * the caller's client so it commits or fails with the change. Each removed
 * link is audited with the actor and the reason "released when asset
 * retired". Returns what was released, for the "Released N device licenses"
 * message.
 *
 * lib/device-seat-release-guard.test.ts fails when a route that retires or
 * deletes an asset does not call this.
 */
export async function releaseDeviceSeatsOfAssets(
  db: Queryable,
  input: { orgId: string; assetIds: (string | null | undefined)[]; actor?: { userId?: string | null; ip?: string | null } },
): Promise<DeviceSeat[]> {
  const ids = [...new Set(input.assetIds.filter((id): id is string => isUuid(id)).map(id => id.toLowerCase()))]
  if (ids.length === 0) return []
  const res = await db.query(
    `SELECT il.a_id AS asset_id, a.name AS asset_name, l.id AS license_id, l.name AS license_name,
            s.id AS service_id, s.name AS service_name
       FROM item_links il
       JOIN assets a ON a.id = il.a_id
       JOIN licenses l ON l.id = il.b_id AND l.organization_id = il.organization_id
       JOIN services s ON s.id = l.service_id
      WHERE il.organization_id = $1 AND il.a_type = 'asset' AND il.a_id = ANY($2::uuid[])
        AND il.b_type = 'license' AND il.role = '${DEVICE_LICENSE_ROLE}'
      ORDER BY lower(s.name), lower(l.name)`,
    [input.orgId, ids],
  )
  const actor: LinkActor = { userId: input.actor?.userId, ip: input.actor?.ip, reason: RELEASED_WHEN_ASSET_RETIRED }
  const released: DeviceSeat[] = []
  for (const r of res.rows) {
    const n = await removeLinks(
      { orgId: input.orgId, from: { type: 'asset', id: r.asset_id }, to: { type: 'license', id: r.license_id }, role: DEVICE_LICENSE_ROLE, actor },
      db,
    )
    if (n > 0) released.push(r)
  }
  return released
}

/**
 * Request form answers as shown: a field whose options are applications
 * (source 'applications') stores the application's id, so it is shown as
 * "<Application> (<Service>)". Returns only the fields it changed.
 */
export async function formDisplayValues(
  orgId: string,
  fields: unknown,
  responses: unknown,
  db: Queryable = pool,
): Promise<Record<string, string>> {
  const list = Array.isArray(fields) ? fields as { name?: unknown; source?: unknown }[] : []
  const answers = responses && typeof responses === 'object' ? responses as Record<string, unknown> : {}
  const wanted = list
    .filter(f => f.source === 'applications' && typeof f.name === 'string' && isUuid(answers[f.name]))
    .map(f => ({ name: f.name as string, id: (answers[f.name as string] as string).toLowerCase() }))
  if (wanted.length === 0) return {}
  const res = await db.query(
    `SELECT a.id, a.name, s.name AS service_name
       FROM applications a JOIN services s ON s.id = a.service_id
      WHERE a.organization_id = $1 AND a.id = ANY($2::uuid[])`,
    [orgId, [...new Set(wanted.map(w => w.id))]],
  )
  const names = new Map<string, string>(res.rows.map(r => [r.id, r.service_name && r.service_name !== r.name ? `${r.name} (${r.service_name})` : r.name]))
  const out: Record<string, string> = {}
  for (const w of wanted) out[w.name] = names.get(w.id) ?? 'An application that no longer exists'
  return out
}
