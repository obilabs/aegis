/**
 * Services, applications and licenses as shown (migration 111), without the
 * database: safe to import in the browser. lib/services.ts re-exports this.
 */

export const SERVICE_KINDS = ['cloud', 'internal'] as const
export type ServiceKind = (typeof SERVICE_KINDS)[number]
export const SERVICE_KIND_LABELS: Record<ServiceKind, string> = { cloud: 'Cloud', internal: 'Internal' }

export const BILLING_PERIODS = ['month', 'year', 'once'] as const
export type BillingPeriod = (typeof BILLING_PERIODS)[number]
export const BILLING_PERIOD_LABELS: Record<BillingPeriod, string> = {
  month: 'per month',
  year: 'per year',
  once: 'one-off',
}

/** "used / total" when seats are counted, "used" when not. */
export function seatsLabel(used: number, total: number | null): string {
  return total === null ? `${used} used` : `${used} / ${total} used`
}

/**
 * Seats free: the seat count minus the holders (never below 0), or null when
 * seats are not counted. The one place this is worked out; seats used is
 * always a count of license_holder links (SEATS_USED in lib/services.ts).
 */
export function seatsFree(used: number, total: number | null): number | null {
  return total === null ? null : Math.max(0, total - used)
}

/** "N of M seats free", or "seats not counted". */
export function seatsFreeLabel(used: number, total: number | null): string {
  const free = seatsFree(used, total)
  return free === null ? 'seats not counted' : `${free} of ${total} seats free`
}

/** A seat a person holds: a license_holder link, with its license and service. */
export interface HeldSeat {
  license_id: string
  license_name: string
  service_id: string
  service_name: string
}

/** The reason written to the audit log when seats are given back at offboarding. */
export const RELEASED_AT_OFFBOARDING = 'released at offboarding'

function listWords(items: string[]): string {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

/**
 * "<Name> already holds <License> on <Service>." for seats on one service; a
 * warning, never a block. Null when there are none.
 */
export function alreadyHoldsMessage(name: string | null | undefined, seats: HeldSeat[]): string | null {
  if (seats.length === 0) return null
  const who = name?.trim() || 'This person'
  return `${who} already holds ${listWords([...new Set(seats.map(s => s.license_name))])} on ${seats[0].service_name}.`
}

/** The confirmation asked before giving a seat on a license with none free. */
export function noFreeSeatMessage(licenseName: string): string {
  return `No seats free on ${licenseName}. Giving one means you need to buy a seat.`
}

/** "Released N seats: <License> (<Service>), ..." or null when none were held. */
export function releasedSeatsMessage(released: HeldSeat[]): string | null {
  if (released.length === 0) return null
  const n = released.length
  return `Released ${n} seat${n === 1 ? '' : 's'}: ${released.map(s => `${s.license_name} (${s.service_name})`).join(', ')}`
}

/** The cost as shown: never $0 for a cost nobody entered. */
export function costLabel(cost: number | string | null, currency: string | null, period: BillingPeriod | null): string {
  if (cost === null || cost === '') return 'No cost entered'
  const n = typeof cost === 'number' ? cost : Number(cost)
  const amount = `${currency ? `${currency} ` : ''}${n.toFixed(2)}`
  return period ? `${amount} ${BILLING_PERIOD_LABELS[period]}` : amount
}
