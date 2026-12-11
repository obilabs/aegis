import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn() } }))

import { costLabel, parseApplication, parseLicense, parseService, seatsLabel } from '@/lib/services'

describe('parseService', () => {
  it('needs a name when creating', () => {
    expect(parseService({ description: 'x' }, true)).toEqual({ ok: false, error: 'name is required' })
    expect(parseService({ name: '  ' }, true).ok).toBe(false)
  })

  it('turns empty choices into "not set"', () => {
    const r = parseService({ name: ' Mail ', kind: '', vendor_id: '', login_url: '' }, true)
    expect(r).toEqual({ ok: true, value: expect.objectContaining({ name: 'Mail', kind: null, vendor_id: null }) })
  })

  it('refuses an unknown kind, request handling or login URL', () => {
    expect(parseService({ name: 'A', kind: 'saas' }, true).ok).toBe(false)
    expect(parseService({ name: 'A', request_handling: 'manager' }, true).ok).toBe(false)
    expect(parseService({ name: 'A', login_url: 'javascript:alert(1)' }, true).ok).toBe(false)
    expect(parseService({ name: 'A', vendor_id: 'not-a-uuid' }, true).ok).toBe(false)
  })

  it('points an owner field at the People section', () => {
    const r = parseService({ name: 'A', owner_id: '6f1c1d0e-6c9b-4f3a-9d1e-0a0b0c0d0e0f' }, true)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/service_owner/)
  })

  it('needs at least one field to change', () => {
    expect(parseService({}, false)).toEqual({ ok: false, error: 'Nothing to change' })
  })
})

describe('parseApplication', () => {
  it('takes a list of access levels and drops blanks', () => {
    const r = parseApplication({ name: 'Outlook', access_levels: ['Standard', ' ', 'Admin'] }, true)
    expect(r).toEqual({ ok: true, value: expect.objectContaining({ access_levels: ['Standard', 'Admin'] }) })
    expect(parseApplication({ name: 'Outlook', access_levels: [] }, true).ok).toBe(false)
  })
})

describe('parseLicense', () => {
  it('keeps a missing cost and seat count as not entered', () => {
    const r = parseLicense({ name: 'Standard', cost: '', seat_count: '' }, true)
    expect(r).toEqual({ ok: true, value: expect.objectContaining({ cost: null, seat_count: null, seat_limit: 'not_entered' }) })
    expect(parseLicense({ name: 'Standard' }, true))
      .toEqual({ ok: true, value: expect.objectContaining({ seat_count: null, seat_limit: 'not_entered' }) })
  })

  it('makes the seat count and its kind agree (migration 113)', () => {
    expect(parseLicense({ name: 'S', seat_count: '5' }, true))
      .toEqual({ ok: true, value: expect.objectContaining({ seat_limit: 'fixed', seat_count: 5 }) })
    expect(parseLicense({ name: 'S', seat_limit: 'unlimited', seat_count: '' }, true))
      .toEqual({ ok: true, value: expect.objectContaining({ seat_limit: 'unlimited', seat_count: null }) })
    expect(parseLicense({ name: 'S', seat_limit: 'unlimited', seat_count: 5 }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', seat_limit: 'not_entered', seat_count: 5 }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', seat_limit: 'fixed' }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', seat_limit: 'some' }, true).ok).toBe(false)
    // A change that touches neither leaves both alone.
    expect(parseLicense({ notes: 'x' }, false)).toEqual({ ok: true, value: { notes: 'x' } })
    // Clearing the number on an edit means not entered.
    expect(parseLicense({ seat_count: '' }, false)).toEqual({ ok: true, value: { seat_count: null, seat_limit: 'not_entered' } })
  })

  it('takes who holds the license: people or devices', () => {
    expect(parseLicense({ name: 'S', assigned_to: 'devices' }, true))
      .toEqual({ ok: true, value: expect.objectContaining({ assigned_to: 'devices' }) })
    expect(parseLicense({ name: 'S', assigned_to: 'robots' }, true).ok).toBe(false)
  })

  it('checks cost, seats, currency, period and renewal date', () => {
    expect(parseLicense({ name: 'S', cost: -1 }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', seat_count: 2.5 }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', currency_code: 'dollars' }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', billing_period: 'week' }, true).ok).toBe(false)
    expect(parseLicense({ name: 'S', renews_on: '31/12/2027' }, true).ok).toBe(false)
    const r = parseLicense({ name: 'S', cost: '12.5', currency_code: 'cad', billing_period: 'year', seat_count: '3', renews_on: '2027-01-31' }, true)
    expect(r).toEqual({ ok: true, value: expect.objectContaining({ cost: 12.5, currency_code: 'CAD', seat_count: 3 }) })
  })
})

describe('labels', () => {
  it('shows seats by their kind', () => {
    expect(seatsLabel({ seat_limit: 'fixed', seat_count: 2, seats_used: 1 })).toBe('1 of 2 free')
    expect(seatsLabel({ seat_limit: 'unlimited', seat_count: null, seats_used: 3 })).toBe('3 used')
    expect(seatsLabel({ seat_limit: 'not_entered', seat_count: null, seats_used: 3 })).toBe('3 used, seat count not entered')
  })

  it('never shows a cost nobody entered as zero', () => {
    expect(costLabel(null, 'USD', 'month')).toBe('Cost not entered')
    expect(costLabel('6', 'USD', 'month')).toBe('USD 6.00 per month')
    expect(costLabel(0, null, null)).toBe('0.00')
  })
})
