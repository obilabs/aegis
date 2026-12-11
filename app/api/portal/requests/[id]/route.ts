import { pool } from '@/lib/db'
import { requireUser, allows } from '@/lib/access'
import {
  REQUEST_HANDLING_LABELS, ROUTING_COLUMNS, ROUTING_JOIN, approverOf, decide, isIt, routingFromRow,
} from '@/lib/request-routing'
import { alreadyHoldsMessage, formDisplayValues, seatOptions, seatsHeldOnService } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Staff, the person who raised the request, or whoever decides it (an
    // owner need not be staff); anyone else reads not found.
    const ctx = await requireUser(request)
    if (ctx instanceof NextResponse) return ctx

    const { orgId } = ctx
    const isStaff = allows(ctx.perms, { level: 'staff' })
    const { id } = await params

    const result = await pool.query(`
      SELECT
        sr.id, sr.request_number, sr.status, sr.priority,
        sr.form_responses, sr.justification, sr.quantity,
        sr.submitted_at, sr.approved_at, sr.rejected_at, sr.fulfilled_at,
        sr.rejection_reason, sr.fulfillment_notes, sr.ticket_id,
        sr.cancelled_at, sr.total_cost, sr.requester_id,
        sr.license_id, sr.seat_given_at, seat_lic.name as seat_license_name,
        NULLIF(btrim(concat_ws(' ', giver.first_name, giver.last_name)), '') as seat_given_by_name,
        ci.name as item_name, ci.slug as item_slug, ci.description as item_description,
        ci.icon as item_icon, ci.requires_approval, ci.request_form,
        ci.estimated_fulfillment_days,
        CONCAT(req.first_name, ' ', req.last_name) as requester_name,
        req.email as requester_email, COALESCE((SELECT d.name FROM departments d WHERE d.id = req.department_id), req.department_legacy) as requester_department,
        req.title as requester_title,
        -- approved_by / rejected_by hold users ids (the approve and reject routes).
        NULLIF(btrim(concat_ws(' ', approver.first_name, approver.last_name)), '') as approved_by_name,
        NULLIF(btrim(concat_ws(' ', rejector.first_name, rejector.last_name)), '') as rejected_by_name,
        (SELECT ra.decided_as FROM request_approvals ra
          WHERE ra.request_id = sr.id ORDER BY ra.decided_at DESC NULLS LAST, ra.created_at DESC LIMIT 1) as decided_as,
        (SELECT ra.decision_notes FROM request_approvals ra
          WHERE ra.request_id = sr.id ORDER BY ra.decided_at DESC NULLS LAST, ra.created_at DESC LIMIT 1) as decision_notes,
        sr.requester_id = (SELECT contact_id FROM users WHERE id = $3) as is_requester,
        ${ROUTING_COLUMNS}
      FROM service_requests sr
      JOIN catalog_items ci ON sr.catalog_item_id = ci.id
      LEFT JOIN contacts req ON sr.requester_id = req.id
      LEFT JOIN users approver ON approver.id = sr.approved_by
      LEFT JOIN users rejector ON rejector.id = sr.rejected_by
      LEFT JOIN service_licenses seat_lic ON seat_lic.id = sr.license_id
      LEFT JOIN users giver ON giver.id = sr.seat_given_by
      ${ROUTING_JOIN}
      WHERE sr.id = $1 AND sr.organization_id = $2
    `, [id, orgId, ctx.userId])

    const row = result.rows[0]
    const routing = row ? routingFromRow(row) : null
    const decision = routing && row.status === 'pending_approval' ? decide(routing, ctx) : null
    if (!row || !(isStaff || row.is_requester || decision?.allowed)) {
      return NextResponse.json({ error: 'Request not found' }, { status: 404 })
    }

    const approver = approverOf(routing!)
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(row)) if (!k.startsWith('rr_')) out[k] = v

    // Seats: what the requester already holds on the service (a warning, not
    // a block; the seat this request gave is not counted against it), and for
    // IT the licenses a seat can be given on.
    const serviceId = routing!.serviceId
    const held = serviceId
      ? (await seatsHeldOnService(orgId, row.requester_id, serviceId)).filter(s => s.license_id !== row.license_id)
      : []
    const canGiveSeat = !!serviceId && isIt(ctx.perms) && !row.license_id
      && (row.status === 'approved' || row.status === 'fulfilled')
    const seats = canGiveSeat ? await seatOptions(orgId, serviceId!) : { options: [], deviceLicenses: 0 }
    const parse = (v: unknown) => {
      if (typeof v !== 'string') return v
      try { return JSON.parse(v) } catch { return null }
    }
    return NextResponse.json({
      ...out,
      form_display: await formDisplayValues(orgId, parse(row.request_form), parse(row.form_responses)),
      held_seats: held,
      already_holds_message: alreadyHoldsMessage(row.requester_name, held),
      can_give_seat: canGiveSeat,
      seat_options: seats.options,
      seat_device_licenses: seats.deviceLicenses,
      approver_kind: approver.kind,
      approver_name: approver.kind === 'owner' ? approver.name : null,
      application_id: routing!.applicationId,
      application_name: routing!.applicationName,
      service_id: serviceId,
      service_name: routing!.serviceName,
      owner_source: routing!.ownerSource,
      request_handling_label: REQUEST_HANDLING_LABELS[routing!.handling],
      can_decide: decision?.allowed === true,
      decide_as: decision?.allowed ? decision.as : null,
    })
  } catch (error) {
    console.error('Error fetching request:', error)
    return NextResponse.json({ error: 'Failed to fetch request' }, { status: 500 })
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireUser(request)
    if (ctx instanceof NextResponse) return ctx

    const { userId, orgId } = ctx
    const isStaff = allows(ctx.perms, { level: 'staff' })
    const { id } = await params
    const body = await request.json()

    // Only allow cancellation of pending requests
    if (body.action === 'cancel') {
      const result = await pool.query(
        `UPDATE service_requests
         SET status = 'cancelled', cancelled_at = NOW(), cancelled_by = $3, updated_at = NOW()
         WHERE id = $1 AND organization_id = $2 AND status = 'pending_approval'
           AND ($4::boolean OR requester_id = (SELECT contact_id FROM users WHERE id = $3))
         RETURNING id`,
        [id, orgId, userId, isStaff]
      )

      if (result.rows.length === 0) {
        return NextResponse.json({ error: 'Request not found or cannot be cancelled' }, { status: 400 })
      }

      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Error updating request:', error)
    return NextResponse.json({ error: 'Failed to update request' }, { status: 500 })
  }
}
