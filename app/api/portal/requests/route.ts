import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { requireUser, allows, getTicketAccessFilter } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { submitRequest } from '@/lib/request-decisions'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  // Scoped like the ticket list: staff see requests in their ticket scope, an
  // end user sees only their own.
  const guard = await requireUser(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()
    const access = await getTicketAccessFilter(guard.userId, orgId, 't', 2)
    const isStaff = allows(guard.perms, { level: 'staff' })

    // Service requests are tickets where request_category is not 'incident'
    // or where the ticket type is not Incident
    const result = await pool.query(`
      SELECT
        t.id,
        t.ticket_number,
        t.prefix,
        t.subject as title,
        tt.name as type,
        ts.name as status,
        ts.color as status_color,
        t.priority,
        t.request_category,
        t.created_at,
        t.approved_at,
        CONCAT(req.first_name, ' ', req.last_name) as requester,
        COALESCE((SELECT d.name FROM departments d WHERE d.id = req.department_id), req.department_legacy) as department,
        CONCAT(asgn.first_name, ' ', asgn.last_name) as assigned_to
      FROM tickets t
      LEFT JOIN ticket_types tt ON t.type_id = tt.id
      LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
      LEFT JOIN contacts req ON t.contact_id = req.id
      LEFT JOIN users asgn ON t.assigned_to = asgn.id
      WHERE t.organization_id = $1
        AND t.is_deleted = false
        AND (
          t.request_category != 'incident'
          OR tt.name != 'Incident'
        )
        ${access.clause}
      ORDER BY t.created_at DESC
    `, [orgId, ...access.params])

    // Also get type counts for sidebar filters
    const typeCounts = await pool.query(`
      SELECT
        COALESCE(tt.name, t.request_category::text) as type_name,
        COUNT(*)::int as count
      FROM tickets t
      LEFT JOIN ticket_types tt ON t.type_id = tt.id
      WHERE t.organization_id = $1
        AND t.is_deleted = false
        AND (
          t.request_category != 'incident'
          OR tt.name != 'Incident'
        )
        ${access.clause}
      GROUP BY COALESCE(tt.name, t.request_category::text)
      ORDER BY count DESC
    `, [orgId, ...access.params])

    // Also get catalog-based service requests
    const catalogRequests = await pool.query(`
      SELECT
        sr.id,
        sr.request_number,
        ci.name as item_name,
        sr.status,
        sr.priority,
        sr.created_at,
        sr.approved_at,
        sr.fulfilled_at,
        sr.rejected_at,
        sr.rejection_reason,
        sr.ticket_id,
        CONCAT(c.first_name, ' ', c.last_name) as requester_name
      FROM service_requests sr
      JOIN catalog_items ci ON sr.catalog_item_id = ci.id
      LEFT JOIN contacts c ON sr.requester_id = c.id
      WHERE sr.organization_id = $1
        AND ($2::boolean OR sr.requester_id = (SELECT contact_id FROM users WHERE id = $3))
      ORDER BY sr.created_at DESC
    `, [orgId, isStaff, guard.userId])

    return NextResponse.json({
      requests: result.rows,
      catalogRequests: catalogRequests.rows,
      typeCounts: typeCounts.rows,
    })
  } catch (error) {
    console.error('Error fetching requests:', error)
    return NextResponse.json({ error: 'Failed to fetch requests' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireUser(request)
    if (ctx instanceof NextResponse) return ctx
    const { orgId } = ctx
    const body = await request.json()
    const { catalog_item_id, form_responses, justification } = body

    if (!catalog_item_id) {
      return NextResponse.json({ error: 'Catalog item is required' }, { status: 400 })
    }

    // Verify catalog item exists and is active
    const itemResult = await pool.query(
      `SELECT id FROM catalog_items
       WHERE id = $1 AND organization_id = $2 AND is_active = true`,
      [catalog_item_id, orgId]
    )

    if (itemResult.rows.length === 0) {
      return NextResponse.json({ error: 'Catalog item not found' }, { status: 404 })
    }

    // The requester is the current user's contact (service_requests.requester_id
    // refers to contacts, migration 110). Every account has one since 110.
    const contactResult = await pool.query(
      `SELECT contact_id FROM users WHERE id = $1 AND organization_id = $2`,
      [ctx.userId, orgId]
    )
    const requesterId = contactResult.rows[0]?.contact_id || null
    if (!requesterId) {
      return NextResponse.json({ error: 'Your account has no contact record; ask an administrator to add one' }, { status: 400 })
    }

    // Who approves is decided here, for the first step, and recorded
    // (lib/request-decisions.ts). With no approval it is approved at once.
    const result = await submitRequest({
      actor: { ...ctx, ip: getClientIp(request.headers) },
      requesterContactId: requesterId,
      catalogItemId: catalog_item_id,
      formResponses: form_responses,
      justification: typeof justification === 'string' && justification.trim() ? justification : null,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    if (result.status === 'approved') {
      try {
        const { createFulfillmentTicket } = await import('@/lib/fulfillment')
        await createFulfillmentTicket(result.id, orgId)
      } catch {
        // Fulfillment ticket creation failure shouldn't block request
      }
    }

    return NextResponse.json({
      id: result.id,
      request_number: result.requestNumber,
      status: result.status,
    }, { status: 201 })
  } catch (error) {
    console.error('Error creating request:', error)
    return NextResponse.json({ error: 'Failed to create request' }, { status: 500 })
  }
}
