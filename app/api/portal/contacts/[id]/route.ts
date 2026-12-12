import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { hasCapabilityOrAdmin } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { releaseSeatsAtOffboarding, releasedSeatsMessage, type HeldSeat } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const updateContactSchema = z.object({
  first_name: z.string().min(1).max(100).optional(),
  last_name: z.string().min(1).max(100).optional(),
  email: z.string().email().optional().nullable(),
  phone: z.string().max(50).optional().nullable(),
  mobile: z.string().max(50).optional().nullable(),
  title: z.string().max(200).optional().nullable(),
  contact_type: z.enum(['employee', 'customer', 'vendor', 'partner']).optional(),
  company_id: z.string().uuid().optional().nullable(),
  location_id: z.string().uuid().optional().nullable(),
  department_id: z.string().uuid().optional().nullable(),
  job_title_id: z.string().uuid().optional().nullable(),
  /** Their manager (a contact): who approves their requests when a service says so. */
  reports_to_id: z.string().uuid().optional().nullable(),
  is_primary: z.boolean().optional(),
  is_vip: z.boolean().optional(),
  has_portal_access: z.boolean().optional(),
  notes: z.string().optional().nullable(),
})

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
      SELECT
        c.*,
        cl.name as company_name,
        d.name as department_name,
        jt.name as job_title_name,
        l.name as location_name,
        COALESCE(NULLIF(btrim(concat_ws(' ', mgr.first_name, mgr.last_name)), ''), mgr.email) as manager_name,
        COALESCE(mgr.is_deleted, false) as manager_is_former,
        u.id as user_id,
        u.email as user_email,
        ur.name as user_role
      FROM contacts c
      LEFT JOIN companies cl ON c.company_id = cl.id
      LEFT JOIN departments d ON c.department_id = d.id
      LEFT JOIN job_titles jt ON c.job_title_id = jt.id
      LEFT JOIN locations l ON c.location_id = l.id
      LEFT JOIN contacts mgr ON mgr.id = c.reports_to_id AND mgr.organization_id = c.organization_id
      LEFT JOIN users u ON u.contact_id = c.id
      LEFT JOIN user_roles ur ON ur.id = u.role_id AND ur.organization_id = c.organization_id
      WHERE c.id = $1 AND c.organization_id = $2 AND c.is_deleted = false
    `, [id, orgId])

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }

    return NextResponse.json(result.rows[0])
  } catch (error) {
    console.error('Error fetching contact:', error)
    return NextResponse.json({ error: 'Failed to fetch contact' }, { status: 500 })
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const { userId, orgId } = ctx

    // Authorization (audit 2026-07-23): editing a contact (people record) is a
    // user_management action — surfaced only on the /portal/contacts people
    // screens, never the ticket flow. Without this any authenticated user could.
    if (!(await hasCapabilityOrAdmin(userId, 'user_management'))) {
      return NextResponse.json({ error: 'Requires user_management capability' }, { status: 403 })
    }

    const body = await request.json()
    const parsed = updateContactSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data

    // A manager is a current contact of the organization, not the person
    // themselves, and not someone who (directly or not) reports to them.
    // These checks give a friendly answer; the rule itself is the database
    // trigger contacts_reports_to_check (migration 115), which also holds
    // when two changes race.
    if (data.reports_to_id) {
      if (data.reports_to_id === id) {
        return NextResponse.json({ error: 'A person cannot be their own manager' }, { status: 400 })
      }
      const chain = await pool.query(
        `WITH RECURSIVE up AS (
           SELECT c.id, c.reports_to_id, 1 AS depth FROM contacts c
            WHERE c.id = $1 AND c.organization_id = $2 AND c.is_deleted = false
           UNION ALL
           SELECT c.id, c.reports_to_id, up.depth + 1 FROM contacts c JOIN up ON c.id = up.reports_to_id
            WHERE c.organization_id = $2 AND up.depth < 50
         )
         SELECT (SELECT count(*) FROM up WHERE depth = 1)::int AS found,
                EXISTS (SELECT 1 FROM up WHERE id = $3) AS loops`,
        [data.reports_to_id, orgId, id],
      )
      if (chain.rows[0].found === 0) {
        return NextResponse.json({ error: 'Manager not found' }, { status: 400 })
      }
      if (chain.rows[0].loops) {
        return NextResponse.json({ error: 'That person reports to this one, so they cannot be their manager' }, { status: 400 })
      }
    }

    const updates: string[] = []
    const values: any[] = []
    let paramIndex = 1

    const fields: Record<string, any> = {
      first_name: data.first_name?.trim(),
      last_name: data.last_name?.trim(),
      email: data.email?.trim(),
      phone: data.phone?.trim(),
      mobile: data.mobile?.trim(),
      title: data.title?.trim(),
      contact_type: data.contact_type,
      company_id: data.company_id,
      location_id: data.location_id,
      department_id: data.department_id,
      job_title_id: data.job_title_id,
      reports_to_id: data.reports_to_id,
      is_primary: data.is_primary,
      is_vip: data.is_vip,
      has_portal_access: data.has_portal_access,
      notes: data.notes?.trim(),
    }

    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) {
        updates.push(`${key} = $${paramIndex++}`)
        values.push(value ?? null)
      }
    }

    if (updates.length === 0) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
    }

    updates.push(`updated_at = NOW()`)
    values.push(id, orgId)

    const result = await pool.query(
      `UPDATE contacts SET ${updates.join(', ')}
       WHERE id = $${paramIndex++} AND organization_id = $${paramIndex} AND is_deleted = false
       RETURNING *`,
      values
    )

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
    }

    const contact = result.rows[0]
    logAudit({
      orgId, userId, action: 'contact_updated', actionCategory: 'update',
      entityType: 'contacts', entityId: id,
      entityName: `${contact.first_name} ${contact.last_name}`,
      newValues: parsed.data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json(contact)
  } catch (error: any) {
    if (error?.code === '23514' && error?.constraint === 'contacts_reports_to_check') {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A contact with this email already exists' }, { status: 409 })
    }
    console.error('Error updating contact:', error)
    return NextResponse.json({ error: 'Failed to update contact' }, { status: 500 })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const { userId, orgId } = ctx

    // Authorization (audit 2026-07-23): deleting a contact is a
    // user_management action. Without this any authenticated user could.
    if (!(await hasCapabilityOrAdmin(userId, 'user_management'))) {
      return NextResponse.json({ error: 'Requires user_management capability' }, { status: 403 })
    }

    // Parse optional delete_reason from request body
    let deleteReason: string | null = null
    try {
      const body = await request.json()
      deleteReason = body?.delete_reason || null
    } catch {
      // No body is fine — delete_reason is optional
    }

    // The contact and the seats they held go together: their license_holder
    // links are given back in the same transaction (lib/services.ts).
    const actorIp = getClientIp(request.headers)
    const client = await pool.connect()
    let released: HeldSeat[]
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `UPDATE contacts
         SET is_deleted = true, deleted_at = NOW(), deleted_by_user_id = $3,
             delete_reason = $4, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2 AND is_deleted = false
         RETURNING id`,
        [id, orgId, userId, deleteReason]
      )
      if (result.rows.length === 0) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
      }
      released = await releaseSeatsAtOffboarding(client, { orgId, contactIds: [id], actor: { userId, ip: actorIp } })
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    logAudit({
      orgId, userId, action: 'contact_deleted', actionCategory: 'delete',
      entityType: 'contacts', entityId: id,
      newValues: released.length ? { seats_released: released.map(s => s.license_id) } : undefined,
      actorIp,
    })

    return NextResponse.json({
      success: true,
      released_seats: released,
      released_message: releasedSeatsMessage(released),
    })
  } catch (error) {
    console.error('Error deleting contact:', error)
    return NextResponse.json({ error: 'Failed to delete contact' }, { status: 500 })
  }
}
