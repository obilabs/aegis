import { beforeEach, describe, expect, it, vi } from 'vitest'

const REQ = '11111111-1111-4111-8111-111111111111'
const LIC = '22222222-2222-4222-8222-222222222222'
const LIC2 = '33333333-3333-4333-8333-333333333333'
const SVC = '44444444-4444-4444-8444-444444444444'
const CONTACT = '55555555-5555-4555-8555-555555555555'
const USER = '66666666-6666-4666-8666-666666666666'
const ORG = '77777777-7777-4777-8777-777777777777'

// A fake transaction client: answers by the statement and records every call.
const state = {
  request: null as Record<string, unknown> | null,
  license: null as Record<string, unknown> | null,
  held: [] as Record<string, unknown>[],
  holders: [] as Record<string, unknown>[],
  insertReturns: [{ id: 'link-1' }] as { id: string }[],
}
const calls: { sql: string; params?: unknown[] }[] = []
const client = {
  query: vi.fn(async (sql: string, params?: unknown[]) => {
    calls.push({ sql, params })
    if (/FROM service_requests sr/.test(sql)) return { rows: state.request ? [state.request] : [], rowCount: state.request ? 1 : 0 }
    if (/FROM service_licenses l\s+WHERE l.organization_id = \$1 AND l.service_id = \$2 AND l.id = \$3/.test(sql)) {
      return { rows: state.license ? [state.license] : [], rowCount: state.license ? 1 : 0 }
    }
    if (/il.a_id = \$2\s/.test(sql) && /l.service_id = \$3/.test(sql)) return { rows: state.held, rowCount: state.held.length }
    if (/il.a_id = ANY/.test(sql)) return { rows: state.holders, rowCount: state.holders.length }
    if (/FROM applications a JOIN services s/.test(sql)) return { rows: [{ id: LIC2, name: 'Word', service_name: 'Office Suite' }], rowCount: 1 }
    if (/INSERT INTO item_links/.test(sql)) return { rows: state.insertReturns, rowCount: state.insertReturns.length }
    if (/DELETE FROM item_links/.test(sql)) return { rows: [], rowCount: 1 }
    return { rows: [], rowCount: 0 }
  }),
  release: vi.fn(),
}

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn(), connect: async () => client } }))

import {
  alreadyHoldsMessage, formDisplayValues, giveSeat, releaseSeatsAtOffboarding, releasedSeatsMessage, seatsFree, seatsFreeLabel,
} from '@/lib/services'

function approved(extra: Record<string, unknown> = {}) {
  return {
    id: REQ, request_number: 42, status: 'approved', requester_id: CONTACT, license_id: null,
    requester_name: 'Ada Lovelace', requester_deleted: false,
    rr_handling: 'owner_approves', rr_application_id: 'app', rr_application_name: 'Word',
    rr_service_id: SVC, rr_service_name: 'Microsoft 365', ...extra,
  }
}

beforeEach(() => {
  calls.length = 0
  client.query.mockClear()
  state.request = approved()
  state.license = { id: LIC, name: 'Business Standard', seat_count: 2, seats_used: 1 }
  state.held = []
  state.holders = []
  state.insertReturns = [{ id: 'link-1' }]
})

const statements = () => calls.map(c => c.sql.trim().split(/\s+/)[0])

describe('seat labels', () => {
  it('counts seats free from seats used, never below zero, null when not counted', () => {
    expect(seatsFree(1, 2)).toBe(1)
    expect(seatsFree(3, 2)).toBe(0)
    expect(seatsFree(5, null)).toBeNull()
    expect(seatsFreeLabel(0, 1)).toBe('1 of 1 seats free')
    expect(seatsFreeLabel(1, 1)).toBe('0 of 1 seats free')
    expect(seatsFreeLabel(4, null)).toBe('seats not counted')
  })

  it('words the warning and the release message', () => {
    const basic = { license_id: LIC, license_name: 'Business Basic', service_id: SVC, service_name: 'Microsoft 365' }
    expect(alreadyHoldsMessage('Ada Lovelace', [])).toBeNull()
    expect(alreadyHoldsMessage('Ada Lovelace', [basic])).toBe('Ada Lovelace already holds Business Basic on Microsoft 365.')
    expect(alreadyHoldsMessage(' ', [basic, { ...basic, license_id: LIC2, license_name: 'Copilot' }]))
      .toBe('This person already holds Business Basic and Copilot on Microsoft 365.')
    expect(releasedSeatsMessage([])).toBeNull()
    expect(releasedSeatsMessage([basic])).toBe('Released 1 seat: Business Basic (Microsoft 365)')
    expect(releasedSeatsMessage([basic, { ...basic, license_name: 'Visio', service_name: 'Visio' }]))
      .toBe('Released 2 seats: Business Basic (Microsoft 365), Visio (Visio)')
  })
})

describe('giveSeat', () => {
  const give = (extra: Partial<Parameters<typeof giveSeat>[0]> = {}) =>
    giveSeat({ orgId: ORG, requestId: REQ, licenseId: LIC, actor: { userId: USER, ip: '203.0.113.9' }, ...extra })

  it('adds a license_holder link with the actor and the request, and records the license, in one transaction', async () => {
    const r = await give()
    expect(r).toEqual({ ok: true, license: { id: LIC, name: 'Business Standard', seat_count: 2, seats_used: 2 }, serviceName: 'Microsoft 365' })
    expect(statements()[0]).toBe('BEGIN')
    expect(statements().at(-1)).toBe('COMMIT')
    const insert = calls.find(c => /INSERT INTO item_links/.test(c.sql))!
    expect(insert.params).toEqual(expect.arrayContaining([USER, '203.0.113.9', CONTACT, LIC, 'license_holder', 'given for request #42']))
    const update = calls.find(c => /UPDATE service_requests/.test(c.sql))!
    expect(update.params).toEqual([LIC, USER, REQ, ORG])
  })

  it('refuses a second seat of the same license for one person', async () => {
    state.held = [{ license_id: LIC, license_name: 'Business Standard', service_id: SVC, service_name: 'Microsoft 365' }]
    const r = await give()
    expect(r).toEqual({ ok: false, status: 409, error: 'Ada Lovelace already holds Business Standard' })
    expect(calls.some(c => /INSERT INTO item_links/.test(c.sql))).toBe(false)
    expect(statements().at(-1)).toBe('ROLLBACK')
  })

  it('also refuses when the database already has the link', async () => {
    state.insertReturns = []
    const r = await give()
    expect(r).toMatchObject({ ok: false, status: 409 })
    expect(calls.some(c => /UPDATE service_requests/.test(c.sql))).toBe(false)
  })

  it('asks to confirm when no seat is free, and gives it once confirmed', async () => {
    state.license = { id: LIC, name: 'Business Basic', seat_count: 1, seats_used: 1 }
    expect(await give()).toEqual({
      ok: false, status: 409, needsConfirm: true,
      error: 'No seats free on Business Basic. Giving one means you need to buy a seat.',
    })
    expect(await give({ confirmNoFreeSeat: true })).toMatchObject({ ok: true })
  })

  it('never asks to confirm when seats are not counted', async () => {
    state.license = { id: LIC, name: 'Site', seat_count: null, seats_used: 40 }
    expect(await give()).toMatchObject({ ok: true })
  })

  it('refuses a request that is not approved, already has a seat, has no application, or a requester who left', async () => {
    state.request = approved({ status: 'pending_approval' })
    expect(await give()).toMatchObject({ ok: false, status: 409, error: 'Give a seat once the request is approved' })
    state.request = approved({ license_id: LIC2 })
    expect(await give()).toMatchObject({ ok: false, status: 409, error: 'A seat was already given for this request' })
    state.request = approved({ rr_service_id: null })
    expect(await give()).toMatchObject({ ok: false, status: 400 })
    state.request = approved({ requester_deleted: true })
    expect(await give()).toMatchObject({ ok: false, status: 409 })
    state.request = null
    expect(await give()).toMatchObject({ ok: false, status: 404 })
  })

  it('refuses a license that is not an active license of the service, or no license at all', async () => {
    state.license = null
    expect(await give()).toEqual({ ok: false, status: 400, error: 'Choose an active license of Microsoft 365' })
    expect(await give({ licenseId: 'nope' })).toEqual({ ok: false, status: 400, error: 'Choose a license' })
  })
})

describe('releaseSeatsAtOffboarding', () => {
  it('removes each license_holder link with the reason and returns what was released', async () => {
    state.holders = [
      { contact_id: CONTACT, license_id: LIC, license_name: 'Business Basic', service_id: SVC, service_name: 'Microsoft 365' },
      { contact_id: CONTACT, license_id: LIC2, license_name: 'Visio', service_id: SVC, service_name: 'Microsoft 365' },
    ]
    const released = await releaseSeatsAtOffboarding(client, { orgId: ORG, contactIds: [CONTACT, null, 'x'], actor: { userId: USER } })
    expect(released.map(s => s.license_name)).toEqual(['Business Basic', 'Visio'])
    const deletes = calls.filter(c => /DELETE FROM item_links/.test(c.sql))
    expect(deletes).toHaveLength(2)
    for (const d of deletes) {
      expect(d.params).toEqual(expect.arrayContaining([USER, 'contact', CONTACT, 'license', 'license_holder', 'released at offboarding']))
    }
    expect(calls.find(c => /il.a_id = ANY/.test(c.sql))!.params).toEqual([ORG, [CONTACT]])
  })

  it('does nothing without a contact', async () => {
    expect(await releaseSeatsAtOffboarding(client, { orgId: ORG, contactIds: [null, undefined] })).toEqual([])
    expect(calls).toHaveLength(0)
  })
})

describe('formDisplayValues', () => {
  it('shows an application field by name and service instead of its id', async () => {
    const fields = [{ name: 'application', source: 'applications' }, { name: 'reason' }]
    expect(await formDisplayValues(ORG, fields, { application: LIC2, reason: 'need it' }, client))
      .toEqual({ application: 'Word (Office Suite)' })
    expect(await formDisplayValues(ORG, fields, { application: 'not-an-id' }, client)).toEqual({})
    expect(await formDisplayValues(ORG, null, {}, client)).toEqual({})
  })
})
