import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { contactTypeSql, personTypeFor } from '@/lib/people-sql'
import { CONTACT_SELECT, jobTitleIdForName, saveContactDetails } from '@/lib/people-directory'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const createContactSchema = z.object({
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  /** The name they go by, shown instead of the first name. */
  preferred_name: z.string().max(100).optional().nullable(),
  pronouns: z.string().max(40).optional().nullable(),
  email: z.string().email().optional().nullable(),
  phone: z.string().max(50).optional().nullable(),
  mobile: z.string().max(50).optional().nullable(),
  /** A job title by name (found, or added to the organization's job titles). job_title_id wins. */
  title: z.string().max(200).optional().nullable(),
  contact_type: z.enum(['employee', 'customer', 'vendor', 'partner']),
  company_id: z.string().uuid().optional().nullable(),
  location_id: z.string().uuid().optional().nullable(),
  department_id: z.string().uuid().optional().nullable(),
  job_title_id: z.string().uuid().optional().nullable(),
  is_primary: z.boolean().optional(),
  is_vip: z.boolean().optional(),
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
        p.id,
        p.first_name,
        p.last_name,
        p.preferred_name,
        p.email,
        p.work_phone as phone,
        p.mobile_phone as mobile,
        jt.name as title,
        dep.name as department,
        p.company_id,
        co.name as company_name,
        ${contactTypeSql('p', 'co')} as contact_type,
        COALESCE(det.is_primary, false) as is_primary,
        COALESCE(det.is_technical, false) as is_technical,
        COALESCE(det.is_billing, false) as is_billing,
        COALESCE(det.is_vip, false) as is_vip,
        EXISTS (SELECT 1 FROM accounts a WHERE a.person_id = p.id AND a.status <> 'deleted') as has_portal_access,
        p.created_at,
        COALESCE(tc.cnt, 0)::int as ticket_count,
        tc.last_ticket as last_ticket_at
      FROM people p
      LEFT JOIN companies co ON p.company_id = co.id
      LEFT JOIN aegis_person_details det ON det.person_id = p.id
      LEFT JOIN job_titles jt ON jt.id = p.job_title_id
      LEFT JOIN departments dep ON dep.id = p.department_id
      LEFT JOIN (
        SELECT contact_id, COUNT(*) as cnt, MAX(created_at) as last_ticket
        FROM tickets
        WHERE organization_id = $1
        GROUP BY contact_id
      ) tc ON p.id = tc.contact_id
      WHERE p.organization_id = $1
        AND p.deleted_at IS NULL
      ORDER BY p.first_name ASC, p.last_name ASC
    `, [orgId])

    return NextResponse.json({ contacts: result.rows })
  } catch (error) {
    console.error('Error fetching contacts:', error)
    return NextResponse.json({ error: 'Failed to fetch contacts' }, { status: 500 })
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
    const parsed = createContactSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data

    // Validate type-specific requirements
    if (data.contact_type === 'employee') {
      if (!data.department_id) {
        return NextResponse.json({ error: 'Employees require a department' }, { status: 400 })
      }
      if (!data.job_title_id) {
        return NextResponse.json({ error: 'Employees require a job title' }, { status: 400 })
      }
    }
    if (['customer', 'vendor', 'partner'].includes(data.contact_type) && !data.company_id) {
      return NextResponse.json({ error: `${data.contact_type} contacts require a company` }, { status: 400 })
    }

    const personType = personTypeFor(data.contact_type)
    const client = await pool.connect()
    let contact: any
    try {
      await client.query('BEGIN')
      const jobTitleId = data.job_title_id || await jobTitleIdForName(client, orgId, data.title, userId)
      const inserted = await client.query(`
        INSERT INTO people (
          organization_id, person_type, first_name, last_name, preferred_name, pronouns, email,
          work_phone, mobile_phone, company_id, location_id, department_id, job_title_id, notes, created_by
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
        RETURNING id
      `, [
        orgId,
        personType,
        data.first_name.trim(),
        data.last_name.trim(),
        data.preferred_name?.trim() || null,
        data.pronouns?.trim() || null,
        data.email?.trim() || null,
        data.phone?.trim() || null,
        data.mobile?.trim() || null,
        // A staff person belongs to the organization, not a company.
        personType === 'staff' ? null : data.company_id || null,
        data.location_id || null,
        data.department_id || null,
        jobTitleId,
        data.notes?.trim() || null,
        userId,
      ])
      const id = inserted.rows[0].id
      await saveContactDetails(client, id, { is_primary: data.is_primary, is_vip: data.is_vip })
      contact = (await client.query(`${CONTACT_SELECT} WHERE p.id = $1`, [id])).rows[0]
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    logAudit({
      orgId, userId, action: 'person.create', actionCategory: 'create',
      entityType: 'contacts', entityId: contact.id,
      entityName: `${data.first_name} ${data.last_name}`,
      newValues: parsed.data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json(contact, { status: 201 })
  } catch (error: any) {
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A contact with this email already exists' }, { status: 409 })
    }
    console.error('Error creating contact:', error)
    return NextResponse.json({ error: 'Failed to create contact' }, { status: 500 })
  }
}
