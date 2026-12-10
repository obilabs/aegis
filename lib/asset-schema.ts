/**
 * Validation for assets, shared by create (POST /api/portal/assets) and
 * update (PATCH /api/portal/assets/[id]) so the two can never disagree.
 */
import { z } from 'zod'

export const ASSET_STATUSES = ['active', 'deployed', 'storage', 'retired', 'disposed'] as const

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
  warranty_expire: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().or(z.literal('').transform(() => null)),
  notes: z.string().max(10_000).optional().nullable(),
}

export const createAssetSchema = z.object({ ...fields, status: fields.status.default('active') })

/** Every field optional; only the fields sent are changed. */
export const updateAssetSchema = z.object(fields).partial()

/** Columns an update may write, in the order checked. */
export const UPDATABLE_ASSET_COLUMNS = Object.keys(fields) as Array<keyof typeof fields>
