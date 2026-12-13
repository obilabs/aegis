import { describe, expect, it } from 'vitest'
import { monthlyEquivalent, resolveCostScope, summarize, type CostLine, type ScopePerson } from '@/lib/license-cost-visibility'

import type { UserPermissions } from '@/lib/roles'

const user: UserPermissions = { permissions: [], ticketAccess: 'own', adminAccess: false }
const p = (id: string, reports_to_id: string | null, former = false, department_id: string | null = null): ScopePerson =>
  ({ id, reports_to_id, department_id, former })

function ids(scope: ReturnType<typeof resolveCostScope>): string[] {
  return scope.kind === 'limited' ? [...scope.contactIds].sort() : []
}

describe('resolveCostScope', () => {
  it('a former manager in the middle does not cut the line, and is not shown', () => {
    const people = [p('top', null), p('mid', 'top', true), p('low', 'mid')]
    expect(ids(resolveCostScope({ perms: user, viewerContactId: 'top', people, departments: [] }))).toEqual(['low', 'top'])
  })

  it('ends on a reporting loop in old data instead of running forever', () => {
    const people = [p('a', 'b'), p('b', 'a'), p('c', 'a')]
    expect(ids(resolveCostScope({ perms: user, viewerContactId: 'a', people, departments: [] }))).toEqual(['a', 'c'])
  })

  it('takes the people above out of a department view', () => {
    const people = [p('boss', null, false, 'd'), p('head', 'boss', false, 'd'), p('m', null, false, 'd')]
    const departments = [{ id: 'd', parent_id: null, head_contact_id: 'head' }]
    expect(ids(resolveCostScope({ perms: user, viewerContactId: 'head', people, departments }))).toEqual(['head', 'm'])
  })

  it('admins and licenses:read see everyone; no contact sees nothing', () => {
    expect(resolveCostScope({ perms: { ...user, permissions: ['admin:full'], adminAccess: true }, viewerContactId: null, people: [], departments: [] }).kind).toBe('everyone')
    expect(resolveCostScope({ perms: { ...user, permissions: ['licenses:read'] }, viewerContactId: 'x', people: [], departments: [] }).kind).toBe('everyone')
    expect(resolveCostScope({ perms: { ...user, permissions: ['reports:read'] }, viewerContactId: null, people: [], departments: [] }).kind).toBe('none')
  })
})

describe('money', () => {
  it('monthly equivalent: month as is, year / 12, once and unknown period none', () => {
    expect(monthlyEquivalent('12.00', 'month')).toBe(12)
    expect(monthlyEquivalent('120', 'year')).toBe(10)
    expect(monthlyEquivalent('100', 'once')).toBeNull()
    expect(monthlyEquivalent('5', null)).toBeNull()
    expect(monthlyEquivalent(null, 'month')).toBeNull()
  })

  it('totals per currency; a cost of zero is a cost, a missing cost is counted', () => {
    const line = (cost: string | null, currency: string | null, period: 'month' | 'year' | 'once' | null): CostLine => ({
      license_id: 'l', license_name: 'L', service_id: 's', service_name: 'S', cost, currency_code: currency,
      billing_period: period, monthly: monthlyEquivalent(cost, period), asset: null,
    })
    const s = summarize([line('0', 'USD', 'month'), line('10', 'USD', 'month'), line('12', 'CAD', 'year'),
      line(null, null, null), line('7', 'USD', null), line('50', 'USD', 'once')])
    expect(s.monthly).toEqual([{ currency: 'CAD', amount: 1 }, { currency: 'USD', amount: 10 }])
    expect(s.once).toEqual([{ currency: 'USD', amount: 50 }])
    expect(s.no_cost).toBe(1)
    expect(s.no_period).toBe(1)
    expect(s.licenses).toBe(6)
  })
})
