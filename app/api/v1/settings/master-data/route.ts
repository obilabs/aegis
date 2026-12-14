import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, serverError } from '@/lib/api-reply'

const BOOLEAN_FIELDS = [
  'enforce_departments',
  'enforce_locations',
  'enforce_job_titles',
  'enforce_asset_types',
  'enforce_asset_models',
  'enforce_vendors',
  'enforce_operating_systems',
  'allow_inline_creation',
  'departments_migrated',
  'locations_migrated',
  'job_titles_migrated',
] as const

const DEFAULTS = Object.fromEntries(BOOLEAN_FIELDS.map(f => [f, false]))

export async function GET(request: NextRequest) {
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { orgId } = ctx

    const result = await pool.query(
      `SELECT * FROM master_data_settings WHERE organization_id = $1`,
      [orgId]
    )

    if (result.rows.length === 0) {
      return ok({ settings: { organization_id: orgId, ...DEFAULTS } })
    }

    return ok({ settings: result.rows[0] })
  } catch (error) {
    console.error('Error fetching master data settings:', error)
    return serverError('Failed to fetch master data settings', error)
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { userId, orgId } = ctx

    // Authorization (audit M1): mutating org master-data config is admin-only.
    if (!(await isAdmin(userId))) {
      return fail(403, 'forbidden', 'Admin access required')
    }

    const body = await request.json()

    // Filter to only accepted boolean fields
    const fields: string[] = []
    const values: any[] = []
    let paramIndex = 2 // $1 is organization_id

    for (const field of BOOLEAN_FIELDS) {
      if (body[field] !== undefined) {
        fields.push(field)
        values.push(!!body[field])
      }
    }

    if (fields.length === 0) {
      return fail(400, 'invalid_request', 'No valid fields to update')
    }

    const insertColumns = ['organization_id', ...fields, 'updated_by'].join(', ')
    const insertValues = ['$1', ...fields.map((_, i) => `$${i + 2}`), `$${fields.length + 2}`].join(', ')
    const updateSet = fields.map((f, i) => `${f} = $${i + 2}`).join(', ')

    const result = await pool.query(
      `INSERT INTO master_data_settings (${insertColumns})
       VALUES (${insertValues})
       ON CONFLICT (organization_id) DO UPDATE SET ${updateSet}, updated_at = NOW(), updated_by = $${fields.length + 2}
       RETURNING *`,
      [orgId, ...values, userId]
    )

    return ok({ settings: result.rows[0] })
  } catch (error) {
    console.error('Error updating master data settings:', error)
    return serverError('Failed to update master data settings', error)
  }
}
