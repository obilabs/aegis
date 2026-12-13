import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { coreCompanyType } from '@/lib/people-sql'
import { hasAddress, placeColumnsSql, saveSite } from '@/lib/location-places'
import {
  COMPANY_REQUEST_TYPES,
  COMPANY_SELECT,
  INTERNAL_COMPANY_REFUSAL,
  saveCompanyDetails,
} from '@/lib/people-directory'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const companyTypeSchema = z.enum(COMPANY_REQUEST_TYPES)

const createCompanySchema = z.object({
  name: z.string().min(1).max(200),
  type: companyTypeSchema.default('customer'),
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
})

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { orgId } = ctx

    const result = await pool.query(`
      SELECT
        c.id,
        c.name,
        d.abbreviation,
        c.company_type as type,
        c.website_url as website,
        c.phone,
        c.email,
        ${placeColumnsSql('l')},
        d.industry,
        d.employee_count,
        (c.deleted_at IS NULL) as is_active,
        c.created_at,
        (SELECT COUNT(*)::int FROM people p
          WHERE p.company_id = c.id AND p.deleted_at IS NULL) as contact_count,
        (SELECT COUNT(*)::int FROM assets a
          WHERE a.company_id = c.id AND a.organization_id = $1 AND a.is_deleted = false) as asset_count,
        (SELECT COUNT(*)::int FROM tickets t
           JOIN ticket_statuses ts ON t.status_id = ts.id
           JOIN people p ON p.id = t.contact_id
          WHERE p.company_id = c.id AND t.organization_id = $1 AND ts.base_status != 'closed') as open_tickets
      FROM companies c
      LEFT JOIN aegis_company_details d ON d.company_id = c.id
      LEFT JOIN locations l ON l.id = c.location_id
      WHERE c.organization_id = $1
      ORDER BY c.name ASC
    `, [orgId])

    return NextResponse.json({ companies: result.rows })
  } catch (error) {
    console.error('Error fetching companies:', error)
    return NextResponse.json({ error: 'Failed to fetch companies' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { userId, orgId } = ctx
    const body = await request.json()
    const parsed = createCompanySchema.safeParse(body)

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
      const name = data.name.trim()
      const siteId = hasAddress(data) ? await saveSite(client, orgId, null, name, data) : null
      const inserted = await client.query(`
        INSERT INTO companies (organization_id, name, company_type, email, phone, website_url, location_id, notes, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING id
      `, [
        orgId,
        name,
        coreCompanyType(data.type),
        data.email?.trim() || null,
        data.phone?.trim() || null,
        data.website?.trim() || null,
        siteId,
        data.notes?.trim() || null,
        userId,
      ])
      const id = inserted.rows[0].id
      await saveCompanyDetails(client, id, { industry: data.industry === undefined ? undefined : data.industry?.trim() || null })
      company = (await client.query(`${COMPANY_SELECT} WHERE c.id = $1`, [id])).rows[0]
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    logAudit({
      orgId, userId, action: 'company.create', actionCategory: 'create',
      entityType: 'companies', entityId: company.id, entityName: data.name,
      newValues: parsed.data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json(company, { status: 201 })
  } catch (error: any) {
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A company with this name already exists' }, { status: 409 })
    }
    console.error('Error creating company:', error)
    return NextResponse.json({ error: 'Failed to create company' }, { status: 500 })
  }
}
