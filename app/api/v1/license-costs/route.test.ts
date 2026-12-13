/**
 * License costs: the route returns only the people in the caller's view.
 *
 * Runs the real route and lib/license-cost-visibility.ts against an
 * in-memory stand-in for the database. The organization:
 *
 *   Cleo (CEO)                          dept Engineering
 *   ├── Ann (manager)                   dept Sales
 *   │   ├── Abe                         dept Engineering
 *   │   │   └── Amy (end user)          dept Sales
 *   │   └── Fay (former, still holds a seat)
 *   ├── Ben (peer manager)              dept Sales
 *   │   └── Bo
 *   └── Hal (head of Engineering)       dept Engineering
 *   Xia (no manager)                    dept Platform (sub-department of Engineering)
 *   Hana (HR, role with license_costs), Ada (admin)
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const C = {
  cleo: id(101), ann: id(102), abe: id(103), amy: id(104), fay: id(105), ben: id(106), bo: id(107),
  hal: id(108), xia: id(109), hana: id(110), ada: id(111),
}
const D = { eng: id(201), sales: id(202), platform: id(203) }
const L = { m365: id(301), yearly: id(302), nocost: id(303), cad: id(304), setup: id(305), eur: id(306) }
const S = { m365: id(401), cad: id(402), other: id(403) }
const A = { laptop: id(501), kiosk: id(502) }

type Person = { id: string; first: string; reports_to_id: string | null; department_id: string | null; former: boolean }
const people: Person[] = [
  { id: C.cleo, first: 'Cleo', reports_to_id: null, department_id: D.eng, former: false },
  { id: C.ann, first: 'Ann', reports_to_id: C.cleo, department_id: D.sales, former: false },
  { id: C.abe, first: 'Abe', reports_to_id: C.ann, department_id: D.eng, former: false },
  { id: C.amy, first: 'Amy', reports_to_id: C.abe, department_id: D.sales, former: false },
  { id: C.fay, first: 'Fay', reports_to_id: C.ann, department_id: D.sales, former: true },
  { id: C.ben, first: 'Ben', reports_to_id: C.cleo, department_id: D.sales, former: false },
  { id: C.bo, first: 'Bo', reports_to_id: C.ben, department_id: D.sales, former: false },
  { id: C.hal, first: 'Hal', reports_to_id: C.cleo, department_id: D.eng, former: false },
  { id: C.xia, first: 'Xia', reports_to_id: null, department_id: D.platform, former: false },
  { id: C.hana, first: 'Hana', reports_to_id: null, department_id: null, former: false },
  { id: C.ada, first: 'Ada', reports_to_id: null, department_id: null, former: false },
]
/** Job titles kept as text; Hana and Ada have none. */
const titles: Record<string, string> = {
  [C.cleo]: 'CEO', [C.ann]: 'Sales Manager', [C.ben]: 'Sales Manager', [C.bo]: 'Sales Rep', [C.amy]: 'Sales Rep',
  [C.fay]: 'Sales Rep', [C.abe]: 'Engineer', [C.hal]: 'Head of Engineering', [C.xia]: 'Engineer',
}
const departments = [
  { id: D.eng, name: 'Engineering', parent_id: null, head_contact_id: C.hal },
  { id: D.sales, name: 'Sales', parent_id: null, head_contact_id: null },
  { id: D.platform, name: 'Platform', parent_id: D.eng, head_contact_id: null },
]
const license = {
  [L.m365]: { license_name: 'Business Standard', service_id: S.m365, service_name: 'Microsoft 365', cost: '12.50', currency_code: 'USD', billing_period: 'month' },
  [L.yearly]: { license_name: 'Copilot', service_id: S.m365, service_name: 'Microsoft 365', cost: '360.00', currency_code: 'USD', billing_period: 'year' },
  [L.nocost]: { license_name: 'Visio', service_id: S.m365, service_name: 'Microsoft 365', cost: null, currency_code: null, billing_period: null },
  [L.cad]: { license_name: 'AutoCAD', service_id: S.cad, service_name: 'Autodesk', cost: '60.00', currency_code: 'USD', billing_period: 'month' },
  [L.setup]: { license_name: 'Onboarding fee', service_id: S.other, service_name: 'Payroll', cost: '100.00', currency_code: 'USD', billing_period: 'once' },
  [L.eur]: { license_name: 'Seat', service_id: S.other, service_name: 'Payroll', cost: '10.00', currency_code: 'EUR', billing_period: 'month' },
} as const
/** Seats: [holder contact, license, asset]. */
const seats: Array<[string | null, string, string | null]> = [
  [C.cleo, L.m365, null], [C.ann, L.m365, null], [C.abe, L.m365, null], [C.amy, L.m365, null],
  [C.amy, L.yearly, null], [C.amy, L.nocost, null], [C.fay, L.m365, null], [C.ben, L.m365, null],
  [C.bo, L.m365, null], [C.hal, L.m365, null], [C.xia, L.eur, null], [C.xia, L.setup, null],
  [C.abe, L.cad, A.laptop], [null, L.cad, A.kiosk],
]

const users: Record<string, { contact: string | null; admin: boolean; caps: string[]; ticket: 'own' | 'team' | 'all' }> = {
  amy: { contact: C.amy, admin: false, caps: [], ticket: 'own' },
  ann: { contact: C.ann, admin: false, caps: [], ticket: 'own' },
  ben: { contact: C.ben, admin: false, caps: [], ticket: 'own' },
  hal: { contact: C.hal, admin: false, caps: [], ticket: 'team' },
  hana: { contact: C.hana, admin: false, caps: ['licenses:read'], ticket: 'own' },
  ada: { contact: C.ada, admin: true, caps: [], ticket: 'all' },
  nocontact: { contact: null, admin: false, caps: [], ticket: 'own' },
}
let actor = 'amy'
const audit: Array<{ action: string; userId: string }> = []

function seatRows(only: string[] | null) {
  return seats
    .map(([contact, lic, asset]) => ({
      contact_id: contact, asset_id: asset, asset_name: asset === A.laptop ? 'LT-001' : asset ? 'KIOSK-1' : null,
      license_id: lic, ...license[lic as keyof typeof license],
    }))
    .filter(r => !only || (r.contact_id !== null && only.includes(r.contact_id)))
}

async function fakeQuery(sql: string, params: unknown[] = []) {
  const s = sql.replace(/\s+/g, ' ')
  if (/^ ?(BEGIN|COMMIT|ROLLBACK)/.test(s) || /pg_advisory_xact_lock/.test(s)) return { rows: [], rowCount: 0 }
  if (/SELECT person_id AS contact_id FROM accounts/.test(s)) {
    const u = Object.entries(users).find(([k]) => id(900 + Object.keys(users).indexOf(k)) === params[0])
    return { rows: u ? [{ contact_id: u[1].contact }] : [], rowCount: u ? 1 : 0 }
  }
  if (/UNION ALL/.test(s)) {
    const rows = seatRows(/ANY\(\$2/.test(s) ? (params[1] as string[]) : null)
    return { rows, rowCount: rows.length }
  }
  if (/AS department_name, c\.job_title_id/.test(s)) {
    const everyone = /person_type = 'staff'/.test(s)
    const rows = people.filter(p => everyone
      ? (!p.former || (params[1] as string[]).includes(p.id))
      : (params[1] as string[]).includes(p.id) && (params[2] as string[]).includes(p.department_id as string))
      .map(p => ({
        id: p.id, department_id: p.department_id,
        department_name: departments.find(d => d.id === p.department_id)?.name ?? null,
        job_title_id: null, job_title: titles[p.id] ?? null,
      }))
    return { rows, rowCount: rows.length }
  }
  if (/FROM people c\b/.test(s)) {
    const ids = params[1] as string[]
    const rows = people.filter(p => ids.includes(p.id)).map(p => ({
      id: p.id, name: p.first, email: null, former: p.former, department_id: p.department_id,
      department_name: departments.find(d => d.id === p.department_id)?.name ?? null, job_title: null,
    }))
    return { rows, rowCount: rows.length }
  }
  if (/FROM people WHERE organization_id/.test(s)) {
    return { rows: people.map(({ id: pid, reports_to_id, department_id, former }) => ({ id: pid, reports_to_id, department_id, former })) }
  }
  if (/FROM departments WHERE organization_id/.test(s)) return { rows: departments }
  if (/FROM audit_logs/.test(s)) {
    const hit = audit.some(a => a.userId === params[1] && a.action === 'license_costs.view_all')
    return { rows: hit ? [{}] : [], rowCount: hit ? 1 : 0 }
  }
  // Before the account lookup: the audit INSERT may name the actor with a sub-select.
  if (/INSERT INTO audit_logs/.test(s)) {
    audit.push({ userId: params[3] as string, action: params[6] as string })
    return { rows: [], rowCount: 1 }
  }
  if (/FROM accounts WHERE id::text = \$1/.test(s)) return { rows: [{ name: 'Someone' }], rowCount: 1 }
  throw new Error(`unexpected query: ${s.slice(0, 120)}`)
}

vi.mock('@/lib/db', () => ({
  pool: {
    query: (sql: string, params?: unknown[]) => fakeQuery(sql, params),
    connect: async () => ({ query: (sql: string, params?: unknown[]) => fakeQuery(sql, params), release: () => {} }),
  },
  query: vi.fn(), queryOne: vi.fn(),
}))
vi.mock('@/lib/access', () => ({
  requireUser: async () => {
    const u = users[actor]
    if (!u) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    return {
      userId: id(900 + Object.keys(users).indexOf(actor)), orgId: ORG, email: `${actor}@example.com`,
      perms: { permissions: u.admin ? ['admin:full', ...u.caps] : u.caps, ticketAccess: u.ticket, adminAccess: u.admin },
    }
  },
}))

const { GET } = await import('./route')

async function view(as: string, qs = '') {
  actor = as
  const res = await GET(new NextRequest(`http://localhost/api/v1/license-costs${qs}`))
  // The view is the reply's `data` (core reply shape); a refusal is the error shape.
  const json = await res.json()
  return { status: res.status, body: res.ok ? json.data : json }
}
const names = (body: { people: Array<{ name: string }> }) => body.people.map(p => p.name).sort()

beforeEach(() => { audit.length = 0 })

describe('GET /api/v1/license-costs: who sees whom', () => {
  it('an end user sees only themselves', async () => {
    const { status, body } = await view('amy')
    expect(status).toBe(200)
    expect(names(body)).toEqual(['Amy'])
    expect(body.unassigned_devices).toBeNull()
  })

  it('an end user cannot ask for their manager', async () => {
    expect((await view('amy', `?person=${C.abe}`)).status).toBe(404)
    expect((await view('amy', `?person=${C.cleo}`)).status).toBe(404)
  })

  it('a manager sees the whole line down, not the former report, their manager or a peer', async () => {
    const { body } = await view('ann')
    expect(names(body)).toEqual(['Abe', 'Amy', 'Ann'])
    expect(body.filters.people.map((p: { name: string }) => p.name)).not.toContain('Fay')
  })

  it('a peer manager does not see the other line, nor anyone above', async () => {
    const { body } = await view('ben')
    expect(names(body)).toEqual(['Ben', 'Bo'])
    expect((await view('ben', `?person=${C.amy}`)).status).toBe(404)
    expect((await view('ben', `?person=${C.ann}`)).status).toBe(404)
    expect((await view('ben', `?person=${C.cleo}`)).status).toBe(404)
  })

  it('a department head sees their department and its sub-departments, never the person above them', async () => {
    const { body } = await view('hal')
    // Engineering: Abe (and Cleo, who is above Hal); Platform: Xia.
    expect(names(body)).toEqual(['Abe', 'Hal', 'Xia'])
    expect((await view('hal', `?person=${C.cleo}`)).status).toBe(404)
  })

  it('a role with license_costs sees everyone, former people flagged and unassigned devices', async () => {
    const { body } = await view('hana')
    expect(names(body)).toEqual(['Abe', 'Amy', 'Ann', 'Ben', 'Bo', 'Cleo', 'Fay', 'Hal', 'Xia'])
    expect(body.people.find((p: { name: string }) => p.name === 'Fay').former).toBe(true)
    expect(body.unassigned_devices.lines).toHaveLength(1)
    expect(body.scope.kind).toBe('everyone')
  })

  it('an admin sees everyone', async () => {
    const { body } = await view('ada')
    expect(body.people).toHaveLength(9)
    expect(body.unassigned_devices.lines[0].asset.name).toBe('KIOSK-1')
  })

  it('an account with no contact sees nothing', async () => {
    const { status, body } = await view('nocontact')
    expect(status).toBe(200)
    expect(body.people).toEqual([])
    expect(body.scope.kind).toBe('none')
  })
})

describe('GET /api/v1/license-costs: audit', () => {
  it("writes one row for everyone's costs, not one per load", async () => {
    await view('hana')
    await view('hana')
    await view('hana', `?department=${D.sales}`)
    expect(audit.filter(a => a.action === 'license_costs.view_all')).toHaveLength(1)
  })

  it('writes nothing for an own or line view', async () => {
    await view('amy')
    await view('ann')
    await view('hal')
    expect(audit).toHaveLength(0)
  })
})

describe('GET /api/v1/license-costs: totals', () => {
  it('monthly equivalent, a missing cost counted not summed, currencies apart, one-time apart', async () => {
    const amy = (await view('amy')).body.people[0]
    // 12.50 a month + 360 a year (30 a month); Visio has no cost.
    expect(amy.summary.monthly).toEqual([{ currency: 'USD', amount: 42.5 }])
    expect(amy.summary.no_cost).toBe(1)
    expect(amy.lines.find((l: { license_name: string }) => l.license_name === 'Visio').cost).toBeNull()

    const xia = (await view('ada', `?person=${C.xia}`)).body
    expect(xia.people).toHaveLength(1)
    expect(xia.summary.monthly).toEqual([{ currency: 'EUR', amount: 10 }])
    expect(xia.summary.once).toEqual([{ currency: 'USD', amount: 100 }])
    expect(xia.unassigned_devices).toBeNull()
  })

  it("a device license counts under the asset's assigned person", async () => {
    const abe = (await view('ann')).body.people.find((p: { name: string }) => p.name === 'Abe')
    expect(abe.lines.find((l: { license_name: string }) => l.license_name === 'AutoCAD').asset.name).toBe('LT-001')
    expect(abe.summary.monthly).toEqual([{ currency: 'USD', amount: 72.5 }])
  })

  it('groups by service with the same totals', async () => {
    const body = (await view('ada')).body
    const m365 = body.services.find((s: { service_name: string }) => s.service_name === 'Microsoft 365')
    expect(m365.seats).toBe(10)
    const autodesk = body.services.find((s: { service_name: string }) => s.service_name === 'Autodesk')
    expect(autodesk.seats).toBe(2)
    expect(autodesk.lines.map((l: { holder: string }) => l.holder).sort()).toEqual(['Abe', 'Unassigned device'])
  })

  it('refuses a filter that is not an id', async () => {
    expect((await view('ada', '?person=x')).status).toBe(400)
  })
})

describe('GET /api/v1/license-costs: by job title and by department', () => {
  type G = { name: string; people: number; licensed_people: number; summary: { monthly: Array<{ currency: string; amount: number }>; no_cost: number } }
  const find = (gs: G[], name: string) => gs.find(g => g.name === name) as G

  it('the everyone view has both, with people, licensed people, totals and the no-cost count', async () => {
    const { body } = await view('hana')
    const rep = find(body.by_job_title, 'Sales Rep')
    // Bo, Amy and Fay (former, still holds a seat).
    expect(rep.people).toBe(3)
    expect(rep.licensed_people).toBe(3)
    // 3 x 12.50 + Copilot 30 a month; Visio has no cost.
    expect(rep.summary.monthly).toEqual([{ currency: 'USD', amount: 67.5 }])
    expect(rep.summary.no_cost).toBe(1)
    const none = find(body.by_job_title, 'No job title')
    expect(none.people).toBe(2)
    expect(none.licensed_people).toBe(0)
    expect(body.by_job_title[body.by_job_title.length - 1].name).toBe('No job title')
    expect(body.by_department.map((g: G) => g.name)).toEqual(['Engineering', 'Platform', 'Sales', 'No department'])
    expect(find(body.by_department, 'Engineering').people).toBe(3)
    expect((await view('ada')).body.by_job_title).not.toBeNull()
  })

  it('a department head gets only the departments they head, without the person above them, and no job title view', async () => {
    const { body } = await view('hal')
    expect(body.by_job_title).toBeNull()
    expect(body.by_department.map((g: G) => g.name)).toEqual(['Engineering', 'Platform'])
    // Engineering: Hal and Abe; Cleo (above Hal) is not counted.
    const eng = find(body.by_department, 'Engineering')
    expect(eng.people).toBe(2)
    expect(eng.summary.monthly).toEqual([{ currency: 'USD', amount: 85 }])
  })

  it('an end user, a manager and a peer manager get neither', async () => {
    for (const who of ['amy', 'ann', 'ben']) {
      const { body } = await view(who)
      expect(body.by_job_title).toBeNull()
      expect(body.by_department).toBeNull()
    }
  })
})
