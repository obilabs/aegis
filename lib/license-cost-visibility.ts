/**
 * Who sees whose license costs, decided here and nowhere else (the page and
 * the route only show what this returns).
 *
 *   everyone signed in      their own licenses
 *   a manager               plus everyone below them, the whole line down
 *                           (contacts.reports_to_id), not only direct reports
 *   a department head       plus everyone in their department and its
 *                           sub-departments (departments.head_contact_id)
 *   admins, and roles with  everyone, including former people still holding
 *   license_costs           a seat and device licenses with nobody assigned
 *
 * Totals by job title and by department: the everyone view only (a per-title
 * total can come close to one person's cost); a department head gets the
 * departments they head, never others and never by job title.
 *
 * Nobody sees anyone above them: the viewer's own managers, all the way up,
 * are taken out of a limited view even when they sit in the viewer's
 * department. Former people (deleted contacts) appear only in the everyone
 * view, marked, because a leaver holding a paid seat is what HR and IT need
 * to find.
 *
 * Cost rule: `service_licenses.cost` is what ONE seat costs per billing period
 * (migration 111 carried it over from applications.cost_per_license). A
 * person's cost is the sum of the seats they hold, so a license's seat limit
 * (fixed, unlimited or not entered) never enters the sum. Monthly equivalent:
 * month as is, year / 12; a one-time cost is totalled separately and never
 * spread. A cost nobody entered, or a cost without a billing period, is left
 * out of every total and counted instead. Currencies are totalled apart and
 * never converted.
 */

import { pool } from '@/lib/db'
import { allows } from '@/lib/access-policy'
import { logAuditOnClient } from '@/lib/audit'
import type { UserPermissions } from '@/lib/permissions'
import type { BillingPeriod } from '@/lib/services-display'

// ---------------------------------------------------------------------------
// Scope (pure)
// ---------------------------------------------------------------------------

export interface ScopePerson {
  id: string
  reports_to_id: string | null
  department_id: string | null
  former: boolean
}

export interface ScopeDepartment {
  id: string
  parent_id: string | null
  head_contact_id: string | null
}

export type CostScope =
  | { kind: 'everyone'; reason: 'admin' | 'license_costs' }
  | { kind: 'none' }
  | {
      kind: 'limited'
      /** The viewer's own contact. */
      self: string
      /** Contacts in view, the viewer included. Never a former person or anyone above the viewer. */
      contactIds: Set<string>
      /** Whether anyone below the viewer in reporting lines is in view. */
      line: boolean
      /** Departments the viewer heads (with their sub-departments). */
      departmentIds: string[]
    }

/** Is this viewer allowed everyone's costs? Admins always; otherwise the license_costs capability. */
export function seesEveryone(perms: UserPermissions): false | 'admin' | 'license_costs' {
  if (perms.adminAccess) return 'admin'
  return allows(perms, { capability: 'license_costs' }) ? 'license_costs' : false
}

/**
 * The contacts a viewer may see costs for. Pure: the caller loads the
 * organization's reporting lines and departments.
 */
export function resolveCostScope(input: {
  perms: UserPermissions
  viewerContactId: string | null
  people: ScopePerson[]
  departments: ScopeDepartment[]
}): CostScope {
  const everyone = seesEveryone(input.perms)
  if (everyone) return { kind: 'everyone', reason: everyone }
  const self = input.viewerContactId
  if (!self) return { kind: 'none' }

  const byId = new Map(input.people.map(p => [p.id, p]))
  const reportsOf = new Map<string, string[]>()
  for (const p of input.people) {
    if (!p.reports_to_id) continue
    const list = reportsOf.get(p.reports_to_id) ?? []
    list.push(p.id)
    reportsOf.set(p.reports_to_id, list)
  }

  // Everyone above the viewer: never in view.
  const above = new Set<string>()
  for (let cur = byId.get(self)?.reports_to_id ?? null; cur && !above.has(cur) && cur !== self;) {
    above.add(cur)
    cur = byId.get(cur)?.reports_to_id ?? null
  }

  const inView = new Set<string>()
  const add = (id: string) => {
    const p = byId.get(id)
    if (p && !p.former && !above.has(id) && id !== self) inView.add(id)
  }

  // The whole line down. A former manager in the middle does not cut the
  // line: the people below them are still below the viewer.
  const seen = new Set<string>([self])
  const queue = [...(reportsOf.get(self) ?? [])]
  while (queue.length) {
    const id = queue.shift() as string
    if (seen.has(id)) continue
    seen.add(id)
    add(id)
    queue.push(...(reportsOf.get(id) ?? []))
  }
  const line = inView.size > 0

  // Departments the viewer heads, and their sub-departments.
  const childrenOf = new Map<string, string[]>()
  for (const d of input.departments) {
    if (!d.parent_id) continue
    const list = childrenOf.get(d.parent_id) ?? []
    list.push(d.id)
    childrenOf.set(d.parent_id, list)
  }
  const headed = new Set<string>()
  const dq = input.departments.filter(d => d.head_contact_id === self).map(d => d.id)
  while (dq.length) {
    const id = dq.shift() as string
    if (headed.has(id)) continue
    headed.add(id)
    dq.push(...(childrenOf.get(id) ?? []))
  }
  if (headed.size) {
    for (const p of input.people) {
      if (p.department_id && headed.has(p.department_id)) add(p.id)
    }
  }

  inView.add(self)
  return { kind: 'limited', self, contactIds: inView, line, departmentIds: [...headed] }
}

// ---------------------------------------------------------------------------
// Money (pure)
// ---------------------------------------------------------------------------

/** Monthly equivalent of one seat: month as is, year / 12, once and unknown period: null. */
export function monthlyEquivalent(cost: number | string | null, period: BillingPeriod | null): number | null {
  if (cost === null || cost === '') return null
  const n = typeof cost === 'number' ? cost : Number(cost)
  if (!Number.isFinite(n)) return null
  if (period === 'month') return n
  if (period === 'year') return n / 12
  return null
}

export interface CostLine {
  license_id: string
  license_name: string
  service_id: string
  service_name: string
  /** One seat, as entered; null = not entered. */
  cost: string | null
  currency_code: string | null
  billing_period: BillingPeriod | null
  /** Monthly equivalent of this seat; null for once, no cost or no period. */
  monthly: number | null
  /** Held through a device: the asset. */
  asset: { id: string; name: string } | null
}

export interface Amount { currency: string | null; amount: number }

export interface CostSummary {
  licenses: number
  /** Monthly equivalent per currency (never converted). */
  monthly: Amount[]
  /** One-time costs per currency, not spread over months. */
  once: Amount[]
  /** Seats with no cost entered: left out of the totals. */
  no_cost: number
  /** Seats with a cost but no billing period: left out of the totals. */
  no_period: number
}

function addTo(map: Map<string, number>, currency: string | null, amount: number) {
  const key = currency ?? ''
  map.set(key, (map.get(key) ?? 0) + amount)
}

function amounts(map: Map<string, number>): Amount[] {
  return [...map.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([c, amount]) => ({ currency: c || null, amount: Math.round(amount * 100) / 100 }))
}

/** Totals of some seats: per currency, nothing guessed. */
export function summarize(lines: CostLine[]): CostSummary {
  const monthly = new Map<string, number>()
  const once = new Map<string, number>()
  let noCost = 0
  let noPeriod = 0
  for (const l of lines) {
    if (l.cost === null) { noCost++; continue }
    if (l.billing_period === 'once') { addTo(once, l.currency_code, Number(l.cost)); continue }
    if (l.monthly === null) { noPeriod++; continue }
    addTo(monthly, l.currency_code, l.monthly)
  }
  return { licenses: lines.length, monthly: amounts(monthly), once: amounts(once), no_cost: noCost, no_period: noPeriod }
}

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

export interface Viewer { userId: string; orgId: string; email: string; perms: UserPermissions }

/** Load what the scope rules need and resolve the viewer's scope. */
export async function loadCostScope(viewer: Viewer): Promise<CostScope> {
  const everyone = seesEveryone(viewer.perms)
  if (everyone) return { kind: 'everyone', reason: everyone }
  const me = await pool.query<{ contact_id: string | null }>(
    `SELECT contact_id FROM users WHERE id = $1 AND organization_id = $2`,
    [viewer.userId, viewer.orgId],
  )
  const viewerContactId = me.rows[0]?.contact_id ?? null
  if (!viewerContactId) return { kind: 'none' }
  const [people, departments] = await Promise.all([
    pool.query<ScopePerson>(
      `SELECT id, reports_to_id, department_id,
              (COALESCE(is_deleted, false) OR deleted_at IS NOT NULL) AS former
         FROM contacts WHERE organization_id = $1`,
      [viewer.orgId],
    ),
    pool.query<ScopeDepartment>(
      `SELECT id, parent_id, head_contact_id
         FROM departments WHERE organization_id = $1 AND COALESCE(is_active, true)`,
      [viewer.orgId],
    ),
  ])
  return resolveCostScope({ perms: viewer.perms, viewerContactId, people: people.rows, departments: departments.rows })
}

export interface PersonCosts {
  contact_id: string
  name: string
  former: boolean
  is_self: boolean
  department_id: string | null
  department_name: string | null
  job_title: string | null
  lines: CostLine[]
  summary: CostSummary
}

export interface ServiceCosts {
  service_id: string
  service_name: string
  /** Seats in view on this service. */
  seats: number
  lines: Array<CostLine & { holder: string; former: boolean }>
  summary: CostSummary
}

/** Totals for one job title or department (organization views). */
export interface GroupCosts {
  /** Job title or department id; null = "No job title" / "No department". */
  id: string | null
  name: string
  /** People in the group: current employees, plus anyone holding a seat. */
  people: number
  /** People in the group holding at least one seat. */
  licensed_people: number
  summary: CostSummary
}

export interface LicenseCostView {
  scope: { kind: 'everyone' | 'limited' | 'none'; reason: string }
  people: PersonCosts[]
  /** Device licenses on assets assigned to nobody: everyone view only. */
  unassigned_devices: { lines: CostLine[]; summary: CostSummary } | null
  services: ServiceCosts[]
  summary: CostSummary
  /** What the page may filter by: only people and departments in view. */
  filters: { people: Array<{ id: string; name: string; former: boolean }>; departments: Array<{ id: string; name: string }> }
  applied: { person: string | null; department: string | null }
  /**
   * Cost by job title: everyone view only (a per-title total can reveal
   * pay-adjacent information). Null otherwise.
   */
  by_job_title: GroupCosts[] | null
  /**
   * Cost by department: every department in the everyone view; a department
   * head gets only the departments they head (without anyone above them).
   * Null for everyone else.
   */
  by_department: GroupCosts[] | null
}

interface SeatRow {
  contact_id: string | null
  asset_id: string | null
  asset_name: string | null
  license_id: string
  license_name: string
  service_id: string
  service_name: string
  cost: string | null
  currency_code: string | null
  billing_period: BillingPeriod | null
}

interface PersonRow {
  id: string
  name: string | null
  email: string | null
  former: boolean
  department_id: string | null
  department_name: string | null
  job_title: string | null
}

/**
 * Seats on active licenses of active services: a person's own seats, and
 * device seats under the asset's assigned person (assets.contact_id). With
 * `contactIds` only those people's seats leave the database.
 */
const SEATS_SQL = `
  SELECT * FROM (
    SELECT il.a_id AS contact_id, NULL::uuid AS asset_id, NULL::text AS asset_name,
           l.id AS license_id, l.name AS license_name, s.id AS service_id, s.name AS service_name,
           l.cost::text AS cost, l.currency_code, l.billing_period
      FROM item_links il
      JOIN service_licenses l ON l.id = il.b_id AND l.is_active AND l.assigned_to = 'people'
      JOIN services s ON s.id = l.service_id AND s.is_active
     WHERE il.organization_id = $1 AND il.a_type = 'contact' AND il.b_type = 'license' AND il.role = 'license_holder'
    UNION ALL
    SELECT a.contact_id, a.id, a.name,
           l.id, l.name, s.id, s.name, l.cost::text, l.currency_code, l.billing_period
      FROM item_links il
      JOIN assets a ON a.id = il.a_id AND a.organization_id = il.organization_id
      JOIN service_licenses l ON l.id = il.b_id AND l.is_active AND l.assigned_to = 'devices'
      JOIN services s ON s.id = l.service_id AND s.is_active
     WHERE il.organization_id = $1 AND il.a_type = 'asset' AND il.b_type = 'license' AND il.role = 'device_license'
  ) seats`

/** Build the view for a resolved scope. Filters only narrow what the scope already allows. */
export async function listLicenseCosts(
  orgId: string,
  scope: CostScope,
  filter: { person?: string | null; department?: string | null } = {},
): Promise<LicenseCostView> {
  const applied = { person: filter.person ?? null, department: filter.department ?? null }
  if (scope.kind === 'none') {
    return {
      scope: { kind: 'none', reason: 'Your account has no contact record, so there are no licenses to show.' },
      people: [], unassigned_devices: null, services: [], summary: summarize([]),
      filters: { people: [], departments: [] }, applied, by_job_title: null, by_department: null,
    }
  }

  const ids = scope.kind === 'limited' ? [...scope.contactIds] : null
  const seats = await pool.query<SeatRow>(
    ids
      ? `${SEATS_SQL} WHERE seats.contact_id = ANY($2::uuid[]) ORDER BY lower(service_name), lower(license_name)`
      : `${SEATS_SQL} ORDER BY lower(service_name), lower(license_name)`,
    ids ? [orgId, ids] : [orgId],
  )

  const holderIds = new Set<string>()
  for (const r of seats.rows) if (r.contact_id) holderIds.add(r.contact_id)
  if (scope.kind === 'limited') holderIds.add(scope.self)
  const peopleRes = holderIds.size
    ? await pool.query<PersonRow>(
      `SELECT c.id, NULLIF(btrim(concat_ws(' ', c.first_name, c.last_name)), '') AS name, c.email,
              (COALESCE(c.is_deleted, false) OR c.deleted_at IS NOT NULL) AS former,
              c.department_id, d.name AS department_name,
              COALESCE(jt.name, c.job_title) AS job_title
         FROM contacts c
         LEFT JOIN departments d ON d.id = c.department_id
         LEFT JOIN job_titles jt ON jt.id = c.job_title_id
        WHERE c.organization_id = $1 AND c.id = ANY($2::uuid[])`,
      [orgId, [...holderIds]],
    )
    : { rows: [] as PersonRow[] }
  const personById = new Map(peopleRes.rows.map(p => [p.id, p]))

  const toLine = (r: SeatRow): CostLine => ({
    license_id: r.license_id, license_name: r.license_name,
    service_id: r.service_id, service_name: r.service_name,
    cost: r.cost, currency_code: r.currency_code, billing_period: r.billing_period,
    monthly: monthlyEquivalent(r.cost, r.billing_period),
    asset: r.asset_id ? { id: r.asset_id, name: r.asset_name ?? 'Device' } : null,
  })

  // Group by person. A seat whose holder is not a known contact of this
  // organization is not shown to anyone.
  const linesByPerson = new Map<string, CostLine[]>()
  const unassigned: CostLine[] = []
  for (const r of seats.rows) {
    if (!r.contact_id) { if (r.asset_id) unassigned.push(toLine(r)); continue }
    if (!personById.has(r.contact_id)) continue
    const list = linesByPerson.get(r.contact_id) ?? []
    list.push(toLine(r))
    linesByPerson.set(r.contact_id, list)
  }

  const self = scope.kind === 'limited' ? scope.self : null
  let people: PersonCosts[] = [...personById.values()]
    .filter(p => linesByPerson.has(p.id) || p.id === self)
    .map(p => {
      const lines = linesByPerson.get(p.id) ?? []
      return {
        contact_id: p.id,
        name: p.name || p.email || 'Unnamed contact',
        former: p.former,
        is_self: p.id === self,
        department_id: p.department_id,
        department_name: p.department_name,
        job_title: p.job_title,
        lines,
        summary: summarize(lines),
      }
    })
    .sort((a, b) => Number(b.is_self) - Number(a.is_self) || Number(a.former) - Number(b.former) || a.name.localeCompare(b.name))

  const filters = {
    people: people.map(p => ({ id: p.contact_id, name: p.name, former: p.former })),
    departments: [...new Map(people.filter(p => p.department_id)
      .map(p => [p.department_id as string, { id: p.department_id as string, name: p.department_name ?? 'Department' }])).values()]
      .sort((a, b) => a.name.localeCompare(b.name)),
  }

  if (applied.person) people = people.filter(p => p.contact_id === applied.person)
  if (applied.department) people = people.filter(p => p.department_id === applied.department)
  const showUnassigned = scope.kind === 'everyone' && !applied.person && !applied.department && unassigned.length > 0

  const byService = new Map<string, ServiceCosts>()
  const addService = (l: CostLine, holder: string, former: boolean) => {
    const s = byService.get(l.service_id) ?? { service_id: l.service_id, service_name: l.service_name, seats: 0, lines: [], summary: summarize([]) }
    s.lines.push({ ...l, holder, former })
    s.seats++
    byService.set(l.service_id, s)
  }
  for (const p of people) for (const l of p.lines) addService(l, p.name, p.former)
  if (showUnassigned) for (const l of unassigned) addService(l, 'Unassigned device', false)
  const services = [...byService.values()]
    .map(s => ({ ...s, summary: summarize(s.lines) }))
    .sort((a, b) => a.service_name.localeCompare(b.service_name))

  const all = [...people.flatMap(p => p.lines), ...(showUnassigned ? unassigned : [])]

  // Organization views: totals per job title and department. They ignore the
  // person and department filters; the scope alone decides who is counted.
  let byJobTitle: GroupCosts[] | null = null
  let byDepartment: GroupCosts[] | null = null
  const headed = scope.kind === 'limited' ? scope.departmentIds : []
  if (scope.kind === 'everyone' || headed.length) {
    const members = await pool.query<GroupMemberRow>(
      scope.kind === 'everyone'
        ? `${GROUP_MEMBERS_SQL}
            WHERE c.organization_id = $1
              AND ((c.contact_type = 'employee' AND NOT (COALESCE(c.is_deleted, false) OR c.deleted_at IS NOT NULL))
                   OR c.id = ANY($2::uuid[]))`
        : `${GROUP_MEMBERS_SQL}
            WHERE c.organization_id = $1 AND c.id = ANY($2::uuid[]) AND c.department_id = ANY($3::uuid[])`,
      scope.kind === 'everyone' ? [orgId, [...linesByPerson.keys()]] : [orgId, [...scope.contactIds], headed],
    )
    byDepartment = groupCosts(members.rows, linesByPerson,
      m => (m.department_id ? { id: m.department_id, name: m.department_name ?? 'Department' } : { id: null, name: 'No department' }))
    if (scope.kind === 'everyone') {
      byJobTitle = groupCosts(members.rows, linesByPerson,
        m => (m.job_title_id || m.job_title
          ? { id: m.job_title_id, name: m.job_title ?? 'Job title' }
          : { id: null, name: 'No job title' }))
    }
  }

  return {
    scope: { kind: scope.kind, reason: scopeReason(scope, people) },
    people,
    unassigned_devices: showUnassigned ? { lines: unassigned, summary: summarize(unassigned) } : null,
    services,
    summary: summarize(all),
    filters,
    applied,
    by_job_title: byJobTitle,
    by_department: byDepartment,
  }
}

interface GroupMemberRow {
  id: string
  department_id: string | null
  department_name: string | null
  job_title_id: string | null
  job_title: string | null
}

const GROUP_MEMBERS_SQL = `
  SELECT c.id, c.department_id, d.name AS department_name, c.job_title_id,
         NULLIF(btrim(COALESCE(jt.name, c.job_title)), '') AS job_title
    FROM contacts c
    LEFT JOIN departments d ON d.id = c.department_id
    LEFT JOIN job_titles jt ON jt.id = c.job_title_id`

/**
 * Totals per group. Pure. A job title kept as text (no job_title_id) groups by
 * its name, case ignored; "No job title" / "No department" come last.
 */
export function groupCosts(
  members: GroupMemberRow[],
  linesByPerson: Map<string, CostLine[]>,
  keyOf: (m: GroupMemberRow) => { id: string | null; name: string },
): GroupCosts[] {
  const groups = new Map<string, { id: string | null; name: string; people: number; licensed: number; lines: CostLine[] }>()
  for (const m of members) {
    const k = keyOf(m)
    const key = k.id ?? (k.name === 'No job title' || k.name === 'No department' ? '' : `name:${k.name.toLowerCase()}`)
    const g = groups.get(key) ?? { id: k.id, name: k.name, people: 0, licensed: 0, lines: [] }
    const lines = linesByPerson.get(m.id) ?? []
    g.people++
    if (lines.length) g.licensed++
    g.lines.push(...lines)
    groups.set(key, g)
  }
  return [...groups.entries()]
    .sort(([ka, a], [kb, b]) => Number(ka === '') - Number(kb === '') || a.name.localeCompare(b.name))
    .map(([, g]) => ({ id: g.id, name: g.name, people: g.people, licensed_people: g.licensed, summary: summarize(g.lines) }))
}

function scopeReason(scope: CostScope, people: PersonCosts[]): string {
  if (scope.kind === 'everyone') {
    return scope.reason === 'admin'
      ? 'You see everyone, because you are an administrator.'
      : "You see everyone, because your role can see everyone's license costs."
  }
  if (scope.kind === 'none') return ''
  const parts = ['your own licenses']
  if (scope.line) parts.push('everyone who has you as Manager, and everyone below them')
  if (scope.departmentIds.length) {
    const names = [...new Set(people.filter(p => p.department_id && scope.departmentIds.includes(p.department_id))
      .map(p => p.department_name).filter(Boolean))]
    parts.push(names.length ? `everyone in the departments you head (${names.join(', ')})` : 'everyone in the departments you head')
  }
  return `You see ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.`
}

/** How long one "viewed everyone's license costs" audit row covers repeat loads. */
export const EVERYONE_VIEW_AUDIT_WINDOW_MINUTES = 5

/**
 * Viewing everyone's costs is pay-adjacent: write one audit row, at most one
 * per viewer every few minutes. Awaited and it throws, so the costs are not
 * shown when the row cannot be written.
 */
export async function auditEveryoneView(viewer: Viewer, ip: string | null, filter: { person?: string | null; department?: string | null }): Promise<boolean> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('license_costs_viewed:' || $1))`, [viewer.userId])
    const recent = await client.query(
      `SELECT 1 FROM audit_log
        WHERE organization_id = $1 AND user_id = $2 AND action = 'license_costs_viewed_all'
          AND created_at > now() - make_interval(mins => $3) LIMIT 1`,
      [viewer.orgId, viewer.userId, EVERYONE_VIEW_AUDIT_WINDOW_MINUTES],
    )
    let written = false
    if (recent.rowCount === 0) {
      const who = await client.query<{ name: string | null }>(`SELECT name FROM "user" WHERE email = $1 LIMIT 1`, [viewer.email])
      await logAuditOnClient(client, {
        orgId: viewer.orgId, userId: viewer.userId,
        action: 'license_costs_viewed_all', actionCategory: 'view',
        entityType: 'license_costs', entityName: "Everyone's license costs",
        newValues: { person: filter.person ?? null, department: filter.department ?? null },
        actorIp: ip, actorName: who.rows[0]?.name ?? viewer.email, actorEmail: viewer.email,
      })
      written = true
    }
    await client.query('COMMIT')
    return written
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
