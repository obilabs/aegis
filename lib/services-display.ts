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

/** The cost as shown: never $0 for a cost nobody entered. */
export function costLabel(cost: number | string | null, currency: string | null, period: BillingPeriod | null): string {
  if (cost === null || cost === '') return 'No cost entered'
  const n = typeof cost === 'number' ? cost : Number(cost)
  const amount = `${currency ? `${currency} ` : ''}${n.toFixed(2)}`
  return period ? `${amount} ${BILLING_PERIOD_LABELS[period]}` : amount
}
