import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { coreCompanyType } from '@/lib/people-sql'
import { hasAddress, saveSite, type Address } from '@/lib/location-places'
import {
  COMPANY_REQUEST_TYPES,
  COMPANY_SELECT,
  INTERNAL_COMPANY_REFUSAL,
  saveCompanyDetails,
} from '@/lib/people-directory'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const updateCompanySchema = z.object({
  name: z.string().min(1).max(200).optional(),
  type: z.enum(COMPANY_REQUEST_TYPES).optional(),
  email: z.string().email().optional().nullable(),
  phone: z.string().max(50).optional().nullable(),
  website: z.string().max(500).optional().nullable(),
  address: z.string().max(500).optional().nullable(),
  city: z.string().max(100).optional().nullable(),
  state: z.string().max(100).optional().nullable(),
  zip: z.string().max(20).optional().nullable(),
  country: z.string().max(100).optional().nullable(),
  industry: z.string().max(100).optional().nullable(),
  notes: z.string().optional().nullable(),
  /** false deletes the company (a soft delete); true restores it. */
  is_active: z.boolean().optional(),
})

const ADDRESS_FIELDS = ['address', 'city', 'state', 'zip', 'country'] as const

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const { orgId } = ctx

    const result = await pool.query(`
      SELECT co.*,
        (SELECT COUNT(*)::int FROM people WHERE company_id = co.id AND deleted_at IS NULL) as contact_count,
        (SELECT COUNT(*)::int FROM assets WHERE company_id = co.id AND is_deleted = false) as asset_count
      FROM (${COMPANY_SELECT} WHERE c.id = $1 AND c.organization_id = $2) co
    `, [id, orgId])

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Company not found' }, { status: 404 })
    }

    return NextResponse.json(result.rows[0])
  } catch (error) {
    console.error('Error fetching company:', error)
    return NextResponse.json({ error: 'Failed to fetch company' }, { status: 500 })
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const { userId, orgId } = ctx
    const body = await request.json()
    const parsed = updateCompanySchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data
    if (data.type === 'internal') {
      return NextResponse.json({ error: INTERNAL_COMPANY_REFUSAL }, { status: 400 })
    }

    const client = await pool.connect()
    let company: any
    try {
      await client.query('BEGIN')

      const current = await client.query(
        `${COMPANY_SELECT} WHERE c.id = $1 AND c.organization_id = $2 FOR UPDATE OF c`,
        [id, orgId],
      )
      if (current.rows.length === 0) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'Company not found' }, { status: 404 })
      }
      const before = current.rows[0]
      const name = data.name?.trim() ?? before.name

      // The address lives on the company's site: the fields not sent keep
      // their current value.
      let siteId: string | null | undefined
      if (ADDRESS_FIELDS.some(f => data[f] !== undefined)) {
        const address: Address = {
          address: data.address !== undefined ? data.address : before.address,
          address2: before.address2,
          city: data.city !== undefined ? data.city : before.city,
          state: data.state !== undefined ? data.state : before.state,
          zip: data.zip !== undefined ? data.zip : before.zip,
          country: data.country !== undefined ? data.country : before.country,
        }
        siteId = hasAddress(address) || before.location_id
          ? await saveSite(client, orgId, before.location_id, name, address)
          : null
      }

      const fields: Record<string, any> = {
        name: data.name?.trim(),
        company_type: data.type ? coreCompanyType(data.type) : undefined,
        email: data.email === undefined ? undefined : data.email?.trim() || null,
        phone: data.phone === undefined ? undefined : data.phone?.trim() || null,
        website_url: data.website === undefined ? undefined : data.website?.trim() || null,
        notes: data.notes === undefined ? undefined : data.notes?.trim() || null,
        location_id: siteId,
      }

      const updates: string[] = []
      const values: any[] = []
      let paramIndex = 1
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) {
          updates.push(`${key} = $${paramIndex++}`)
          values.push(value ?? null)
        }
      }
      // A company is never removed: is_active false is a soft delete.
      if (data.is_active === false && before.is_active) {
        updates.push(`deleted_at = NOW()`, `deleted_by = $${paramIndex++}`)
        values.push(userId)
      } else if (data.is_active === true && !before.is_active) {
        updates.push(`deleted_at = NULL`, `deleted_by = NULL`)
      }

      const industry = data.industry === undefined ? undefined : data.industry?.trim() || null
      if (updates.length === 0 && industry === undefined && data.is_active === undefined) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
      }

      if (updates.length > 0) {
        values.push(id)
        await client.query(`UPDATE companies SET ${updates.join(', ')} WHERE id = $${paramIndex}`, values)
      }
      await saveCompanyDetails(client, id, { industry })

      company = (await client.query(`${COMPANY_SELECT} WHERE c.id = $1`, [id])).rows[0]
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    logAudit({
      orgId, userId, action: 'company.update', actionCategory: 'update',
      entityType: 'companies', entityId: id, entityName: company.name,
      newValues: parsed.data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json(company)
  } catch (error: any) {
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A company with this name already exists' }, { status: 409 })
    }
    console.error('Error updating company:', error)
    return NextResponse.json({ error: 'Failed to update company' }, { status: 500 })
  }
}
