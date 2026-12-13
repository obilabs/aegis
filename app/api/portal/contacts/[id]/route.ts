import { pool } from '@/lib/db'
import { requireStaff } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { releasedSeatsMessage, type HeldSeat } from '@/lib/services'
import { softDeletePerson } from '@/lib/person-delete'
import { personNameSql, personTypeFor } from '@/lib/people-sql'
import {
  CONTACT_SELECT,
  checkReportsTo,
  jobTitleIdForName,
  reportsToRefusal,
  saveContactDetails,
} from '@/lib/people-directory'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const updateContactSchema = z.object({
  first_name: z.string().min(1).max(100).optional(),
  last_name: z.string().min(1).max(100).optional(),
  /** The name they go by, shown instead of the first name. */
  preferred_name: z.string().max(100).optional().nullable(),
  pronouns: z.string().max(40).optional().nullable(),
  email: z.string().email().optional().nullable(),
  phone: z.string().max(50).optional().nullable(),
  mobile: z.string().max(50).optional().nullable(),
  /** A job title by name (found, or added to the organization's job titles). job_title_id wins. */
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
        -- Says "(deleted)" itself for a manager who has left.
        CASE WHEN mgr.id IS NULL THEN NULL ELSE ${personNameSql('mgr')} END as manager_name,
        COALESCE(mgr.deleted_at IS NOT NULL, false) as manager_is_former,
        u.id as user_id,
        u.email as user_email,
        (SELECT string_agg(r.name, ', ' ORDER BY r.name)
           FROM account_roles ar JOIN roles r ON r.id = ar.role_id
          WHERE ar.account_id = u.id AND r.organization_id = c.organization_id) as user_role
      FROM (${CONTACT_SELECT} WHERE p.id = $1 AND p.organization_id = $2 AND p.deleted_at IS NULL) c
      LEFT JOIN people mgr ON mgr.id = c.reports_to_id AND mgr.organization_id = c.organization_id
      LEFT JOIN accounts u ON u.person_id = c.id AND u.status <> 'deleted'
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
    if (!(await hasPermission(userId, 'people:write'))) {
      return NextResponse.json({ error: 'Requires the people:write permission' }, { status: 403 })
    }

    const body = await request.json()
    const parsed = updateContactSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data
    const personType = data.contact_type ? personTypeFor(data.contact_type) : undefined

    const client = await pool.connect()
    let contact: any
    try {
      await client.query('BEGIN')

      const current = await client.query(
        `SELECT person_type FROM people
          WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL FOR UPDATE`,
        [id, orgId],
      )
      if (current.rows.length === 0) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'Contact not found' }, { status: 404 })
      }
      const staff = (personType ?? current.rows[0].person_type) === 'staff'

      // A manager is a current person of the organization, not the person
      // themselves, and not someone who (directly or not) reports to them.
      // The database checks it, in this transaction, before the write.
      if (data.reports_to_id !== undefined) {
        await checkReportsTo(client, id, orgId, data.reports_to_id)
      }

      const jobTitleId = data.job_title_id !== undefined
        ? data.job_title_id
        : data.title !== undefined
          ? await jobTitleIdForName(client, orgId, data.title, userId)
          : undefined

      const fields: Record<string, any> = {
        first_name: data.first_name?.trim(),
        last_name: data.last_name?.trim(),
        preferred_name: data.preferred_name === undefined ? undefined : data.preferred_name?.trim() || null,
        pronouns: data.pronouns === undefined ? undefined : data.pronouns?.trim() || null,
        email: data.email === undefined ? undefined : data.email?.trim() || null,
        work_phone: data.phone === undefined ? undefined : data.phone?.trim() || null,
        mobile_phone: data.mobile === undefined ? undefined : data.mobile?.trim() || null,
        person_type: personType,
        // A staff person belongs to the organization, not a company.
        company_id: staff
          ? (personType === 'staff' || data.company_id !== undefined ? null : undefined)
          : data.company_id,
        location_id: data.location_id,
        department_id: data.department_id,
        job_title_id: jobTitleId,
        reports_to_id: data.reports_to_id,
        notes: data.notes === undefined ? undefined : data.notes?.trim() || null,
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

      const hasFlags = data.is_primary !== undefined || data.is_vip !== undefined
      if (updates.length === 0 && !hasFlags) {
        await client.query('ROLLBACK')
        return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
      }

      if (updates.length > 0) {
        values.push(id, orgId)
        await client.query(
          `UPDATE people SET ${updates.join(', ')}
           WHERE id = $${paramIndex++} AND organization_id = $${paramIndex}`,
          values
        )
      }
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
      orgId, userId, action: 'person.update', actionCategory: 'update',
      entityType: 'contacts', entityId: id,
      entityName: `${contact.first_name ?? ''} ${contact.last_name ?? ''}`.trim(),
      newValues: parsed.data,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json(contact)
  } catch (error: any) {
    const refused = reportsToRefusal(error)
    if (refused) {
      return NextResponse.json({ error: refused }, { status: 400 })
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
    if (!(await hasPermission(userId, 'people:delete'))) {
      return NextResponse.json({ error: 'Requires the people:delete permission' }, { status: 403 })
    }

    // Parse optional delete_reason from request body
    let deleteReason: string | null = null
    try {
      const body = await request.json()
      deleteReason = body?.delete_reason || null
    } catch {
      // No body is fine — delete_reason is optional
    }

    // A soft delete: the person stays, history names them "(deleted)", and an
    // admin can restore or erase them from the trash. Their account is
    // suspended and the seats they held go back, in the same transaction
    // (lib/person-delete.ts).
    const actorIp = getClientIp(request.headers)
    const client = await pool.connect()
    let released: HeldSeat[]
    let suspendedAccountId: string | null
    try {
      await client.query('BEGIN')
      const result = await softDeletePerson(client, { personId: id, orgId, actorId: userId, reason: deleteReason, actorIp })
      if (result.kind !== 'deleted') {
        await client.query('ROLLBACK')
        return result.kind === 'not_found'
          ? NextResponse.json({ error: 'Contact not found' }, { status: 404 })
          : NextResponse.json({ error: result.error }, { status: result.status })
      }
      released = result.released
      suspendedAccountId = result.suspendedAccountId
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    logAudit({
      orgId, userId, action: 'person.delete', actionCategory: 'delete',
      entityType: 'contacts', entityId: id,
      newValues: released.length || suspendedAccountId
        ? { seats_released: released.map(s => s.license_id), account_suspended: suspendedAccountId }
        : undefined,
      actorIp,
    })

    return NextResponse.json({
      success: true,
      account_suspended: suspendedAccountId !== null,
      released_seats: released,
      released_message: releasedSeatsMessage(released),
    })
  } catch (error) {
    console.error('Error deleting contact:', error)
    return NextResponse.json({ error: 'Failed to delete contact' }, { status: 500 })
  }
}
