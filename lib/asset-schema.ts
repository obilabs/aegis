/**
 * Validation for assets, shared by create (POST /api/portal/assets) and
 * update (PATCH /api/portal/assets/[id]) so the two can never disagree.
 */
import { z } from 'zod'

export const ASSET_STATUSES = ['active', 'deployed', 'storage', 'retired', 'disposed'] as const

/**
 * The statuses that mean an asset is out of use (migration 113): setting one
 * gives back the asset's device licenses (releaseDeviceSeatsOfAssets in
 * lib/services.ts).
 */
export const RETIRED_ASSET_STATUSES: readonly (typeof ASSET_STATUSES)[number][] = ['retired', 'disposed']

export function isRetiredAssetStatus(status: unknown): boolean {
  return typeof status === 'string' && (RETIRED_ASSET_STATUSES as readonly string[]).includes(status)
}

/**
 * Whether the organization owns the asset or only uses it (migration 109).
 * Same list as the CHECK assets_ownership_check.
 */
export const ASSET_OWNERSHIPS = ['owned', 'leased', 'vendor_owned', 'rented'] as const
export type AssetOwnership = (typeof ASSET_OWNERSHIPS)[number]

export const ASSET_OWNERSHIP_LABELS: Record<AssetOwnership, string> = {
  owned: 'Owned',
  leased: 'Leased',
  vendor_owned: 'Vendor-owned',
  rented: 'Rented',
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().or(z.literal('').transform(() => null))

const optionalText = (max: number) =>
  z.string().trim().max(max).optional().nullable().transform(v => (v ? v : null))

const fields = {
  name: z.string().trim().min(1).max(255),
  asset_tag: optionalText(100),
  type_id: z.string().uuid().optional().nullable(),
  make: optionalText(100),
  model: optionalText(100),
  serial_number: optionalText(100),
  hostname: optionalText(255),
  status: z.enum(ASSET_STATUSES),
  company_id: z.string().uuid().optional().nullable(),
  contact_id: z.string().uuid().optional().nullable(),
  warranty_expire: isoDate,
  notes: z.string().max(10_000).optional().nullable(),
  ownership: z.enum(ASSET_OWNERSHIPS),
  owned_by_company_id: z.string().uuid().optional().nullable().or(z.literal('').transform(() => null)),
  ownership_ends_on: isoDate,
}

export const createAssetSchema = z.object({
  ...fields,
  status: fields.status.default('active'),
  ownership: fields.ownership.default('owned'),
})

/** Every field optional; only the fields sent are changed. */
export const updateAssetSchema = z.object(fields).partial()

/** Columns an update may write, in the order checked. */
export const UPDATABLE_ASSET_COLUMNS = Object.keys(fields) as Array<keyof typeof fields>

/**
 * The rule the database enforces (assets_ownership_company_check and
 * assets_ownership_ends_check), as a message for the person filling the form:
 * a company is named exactly when the organization does not own the asset,
 * and only an asset it does not own has an end date. Null when it holds.
 */
export function ownershipProblem(v: {
  ownership?: string | null
  owned_by_company_id?: string | null
  ownership_ends_on?: string | null
}): string | null {
  const ownership = v.ownership ?? 'owned'
  if (ownership === 'owned') {
    if (v.owned_by_company_id) return 'An owned asset has no owning company. Choose leased, rented or vendor-owned, or clear the company.'
    if (v.ownership_ends_on) return 'Only a leased, rented or vendor-owned asset has an end date.'
    return null
  }
  if (!v.owned_by_company_id) return 'Choose the company that owns a leased, rented or vendor-owned asset.'
  return null
}
