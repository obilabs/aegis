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

/**
 * How a license's seats are counted (migration 113): a fixed number, no
 * limit, or a number nobody has entered yet. seat_count is set exactly when
 * the limit is fixed.
 */
export const SEAT_LIMITS = ['fixed', 'unlimited', 'not_entered'] as const
export type SeatLimit = (typeof SEAT_LIMITS)[number]

/** Who holds a license's seats (migration 113): people (license_holder) or devices (device_license). */
export const LICENSE_HOLDER_KINDS = ['people', 'devices'] as const
export type LicenseHolderKind = (typeof LICENSE_HOLDER_KINDS)[number]
export const LICENSE_HOLDER_KIND_LABELS: Record<LicenseHolderKind, string> = {
  people: 'People',
  devices: 'Devices',
}

/** What one seat counts when nobody says otherwise (shared vocabulary: seat_unit). */
export const DEFAULT_SEAT_UNIT = 'seat'

/**
 * Where a license or a seat link came from: a person entered it, or the
 * integration named in `source` created it (shared vocabulary).
 */
export const MANUAL_SOURCE = 'manual'

/**
 * The fields an integration fills on a license it created. On such a license
 * they are read-only on screen; the database refuses a person's change to
 * them, and refuses a sync's change to anything else (licenses_sync_rule()).
 * lib/license-sync-rule.test.ts keeps this list and the trigger in step.
 */
export const SYNC_FILLED_LICENSE_FIELDS = ['name', 'seat_limit', 'seat_count', 'seat_unit', 'assigned_to', 'is_active'] as const
export type SyncFilledLicenseField = (typeof SYNC_FILLED_LICENSE_FIELDS)[number]

/** Where a license came from, as stored. */
export interface LicenseSource {
  source: string
  last_synced_at: string | Date | null
}

/** True when an integration created the license (its filled fields are read-only). */
export function isSynced(l: LicenseSource): boolean {
  return l.source !== MANUAL_SOURCE
}

/** "from <integration>, synced <time>" for a synced license; null for one a person entered. */
export function sourceLabel(l: LicenseSource): string | null {
  if (!isSynced(l)) return null
  const at = l.last_synced_at ? new Date(l.last_synced_at) : null
  return at && !Number.isNaN(at.getTime())
    ? `from ${l.source}, synced ${at.toLocaleString()}`
    : `from ${l.source}`
}

/** Said when a person tries to change what a sync fills. */
export function syncFilledMessage(source: string): string {
  return `This license comes from ${source}: its name, seats and status are filled by the sync and cannot be changed here`
}

/** What the seat functions need to know about a license. */
export interface SeatCount {
  seat_limit: SeatLimit
  seat_count: number | null
  /** Holders of the license's kind: SEATS_USED in lib/services.ts. */
  seats_used: number
}

/**
 * Seats free: the seat count minus the holders (never below 0) when the
 * limit is fixed; null when it is unlimited or not entered, which are never
 * full. The one place this is worked out.
 */
export function seatsFree(l: SeatCount): number | null {
  return l.seat_limit === 'fixed' && l.seat_count !== null ? Math.max(0, l.seat_count - l.seats_used) : null
}

/** True when a fixed license has no seat free (giving one asks first). */
export function isFull(l: SeatCount): boolean {
  return seatsFree(l) === 0
}

/** True when a fixed license has more holders than seats. */
export function isOverLimit(l: SeatCount): boolean {
  return l.seat_limit === 'fixed' && l.seat_count !== null && l.seats_used > l.seat_count
}

/** The marker shown where a license's seat count is missing, so someone fills it in. */
export const SEAT_COUNT_NOT_ENTERED = 'Seat count not entered'

/**
 * Seats as shown everywhere (service page, license page, request seat
 * picker, services list): "N of M free", "N used" (unlimited) or
 * "N used, seat count not entered".
 */
export function seatsLabel(l: SeatCount): string {
  if (l.seat_limit === 'fixed' && l.seat_count !== null) return `${seatsFree(l)} of ${l.seat_count} free`
  if (l.seat_limit === 'unlimited') return `${l.seats_used} used`
  return `${l.seats_used} used, seat count not entered`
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

/** The reason written to the audit log when an asset's device seats are given back. */
export const RELEASED_WHEN_ASSET_RETIRED = 'released when asset retired'

/** A device seat an asset held: a device_license link, with its license and service. */
export interface DeviceSeat {
  asset_id: string
  asset_name: string
  license_id: string
  license_name: string
  service_id: string
  service_name: string
}

/** "Released N device licenses: <License> (<Service>), ..." or null when none were held. */
export function releasedDeviceSeatsMessage(released: DeviceSeat[]): string | null {
  if (released.length === 0) return null
  const n = released.length
  return `Released ${n} device license${n === 1 ? '' : 's'}: ${released.map(s => `${s.license_name} (${s.service_name})`).join(', ')}`
}

/** Said in the request seat picker when a service's licenses are all held by devices. */
export const DEVICE_LICENSES_NOT_REQUESTED = 'Device licenses are given from the license page'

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
  if (cost === null || cost === '') return 'Cost not entered'
  const n = typeof cost === 'number' ? cost : Number(cost)
  const amount = `${currency ? `${currency} ` : ''}${n.toFixed(2)}`
  return period ? `${amount} ${BILLING_PERIOD_LABELS[period]}` : amount
}
