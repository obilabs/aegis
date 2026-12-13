/**
 * Seats given back when a person is deleted or an account suspended
 * (lib/services.ts releaseSeatsAtOffboarding). The reply body of those
 * endpoints is core's person or account shape, which has no room for them,
 * so they travel in one response header as URI-encoded JSON:
 * `[{ license_id, license_name, service_id, service_name }]`. Pages read it with
 * releasedSeatsFrom() and show releasedSeatsMessage().
 */
import type { HeldSeat } from '@/lib/services-display'

export const RELEASED_SEATS_HEADER = 'X-Aegis-Released-Seats'

export function releasedSeatsHeader(released: HeldSeat[]): string {
  return encodeURIComponent(JSON.stringify(released.map(s => ({
    license_id: s.license_id, license_name: s.license_name, service_id: s.service_id, service_name: s.service_name,
  }))))
}

/** The seats in a reply's header, or none. */
export function releasedSeatsFrom(headers: Headers): HeldSeat[] {
  const raw = headers.get(RELEASED_SEATS_HEADER)
  if (!raw) return []
  try {
    const v = JSON.parse(decodeURIComponent(raw))
    return Array.isArray(v) ? v as HeldSeat[] : []
  } catch {
    return []
  }
}
