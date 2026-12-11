import { pool } from '@/lib/db'
import { requireUser, allows } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import {
  APPROVAL_CHAIN_LABELS, DECIDED_AS_LABELS, REQUEST_HANDLING_LABELS, STEP_KIND_LABELS, isIt, routeReasonText,
} from '@/lib/request-routing'
import { approvalView, cancelRequest } from '@/lib/request-decisions'
import { alreadyHoldsMessage, formDisplayValues, seatOptions, seatsHeldOnService } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Staff, the requester, and the people of its approval chain (their
    // manager, an approver past or waiting, a stand-in, the owner, IT; none of
    // them need be staff); anyone else reads not found.
    const ctx = await requireUser(request)
    if (ctx instanceof NextResponse) return ctx

    const { orgId } = ctx
    const isStaff = allows(ctx.perms, { level: 'staff' })
    const { id } = await params

    // Who decides, the steps so far and who may cancel (lib/request-decisions.ts).
    const view = await approvalView({ ...ctx }, id)
    if (!view || !(isStaff || view.involved || view.canDecide)) {
      return NextResponse.json({ error: 'Request not found' }, { status: 404 })
    }
    const { routing } = view

    const result = await pool.query(`
      SELECT
        sr.id, sr.request_number, sr.status, sr.priority,
        sr.form_responses, sr.justification, sr.quantity,
        sr.submitted_at, sr.approved_at, sr.rejected_at, sr.fulfilled_at,
        sr.rejection_reason, sr.fulfillment_notes, sr.ticket_id,
        sr.cancelled_at, sr.cancel_reason, sr.total_cost, sr.requester_id,
        NULLIF(btrim(concat_ws(' ', canceller.first_name, canceller.last_name)), '') as cancelled_by_name,
        sr.license_id, sr.seat_given_at, seat_lic.name as seat_license_name,
        NULLIF(btrim(concat_ws(' ', giver.first_name, giver.last_name)), '') as seat_given_by_name,
        ci.name as item_name, ci.slug as item_slug, ci.description as item_description,
        ci.icon as item_icon, ci.request_form,
        ci.estimated_fulfillment_days,
        CONCAT(req.first_name, ' ', req.last_name) as requester_name,
        req.email as requester_email, COALESCE((SELECT d.name FROM departments d WHERE d.id = req.department_id), req.department_legacy) as requester_department,
        req.title as requester_title,
        -- approved_by / rejected_by hold users ids (the approve and reject routes).
        NULLIF(btrim(concat_ws(' ', approver.first_name, approver.last_name)), '') as approved_by_name,
        NULLIF(btrim(concat_ws(' ', rejector.first_name, rejector.last_name)), '') as rejected_by_name
      FROM service_requests sr
      JOIN catalog_items ci ON sr.catalog_item_id = ci.id
      LEFT JOIN contacts req ON sr.requester_id = req.id
      LEFT JOIN users approver ON approver.id = sr.approved_by
      LEFT JOIN users rejector ON rejector.id = sr.rejected_by
      LEFT JOIN users canceller ON canceller.id = sr.cancelled_by
      LEFT JOIN service_licenses seat_lic ON seat_lic.id = sr.license_id
      LEFT JOIN users giver ON giver.id = sr.seat_given_by
      WHERE sr.id = $1 AND sr.organization_id = $2
    `, [id, orgId])

    const row = result.rows[0]
    if (!row) return NextResponse.json({ error: 'Request not found' }, { status: 404 })
    const out: Record<string, unknown> = { ...row }

    // Seats: what the requester already holds on the service (a warning, not
    // a block; the seat this request gave is not counted against it), and for
    // IT the licenses a seat can be given on.
    const serviceId = routing.serviceId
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
      application_id: routing.applicationId,
      application_name: routing.applicationName,
      service_id: serviceId,
      service_name: routing.serviceName,
      request_handling_label: REQUEST_HANDLING_LABELS[routing.handling],
      approval_chain: view.chain,
      approval_chain_label: APPROVAL_CHAIN_LABELS[view.chain],
      // Fixed when the request was submitted (catalog item, else service, else organization default).
      requires_approval: view.chain !== 'none',
      // The waiting step: its actual approver and why, not the service's setting.
      waiting_step: view.waiting ? {
        step_order: view.waiting.step_order,
        kind: view.waiting.approver_kind,
        kind_label: STEP_KIND_LABELS[view.waiting.approver_kind ?? 'it'],
        approver_name: view.waiting.approver_name,
        why: view.waitingText,
      } : null,
      steps: view.steps.map(st => ({
        step_order: st.step_order,
        kind: st.approver_kind,
        kind_label: st.approver_kind ? STEP_KIND_LABELS[st.approver_kind] : 'Approval',
        approver_name: st.approver_name,
        why: routeReasonText(st.route_reason, st.approver_name),
        decision: st.decision,
        decided_at: st.decided_at,
        decided_as: st.decided_as,
        decided_as_label: st.decided_as ? DECIDED_AS_LABELS[st.decided_as] ?? st.decided_as : null,
        decided_by_name: st.decided_by_name,
        delegated_from_name: st.delegated_from_name,
        notes: st.decision_notes,
        started_at: st.created_at,
      })),
      is_requester: view.isRequester,
      can_decide: view.canDecide,
      decide_as: view.decideAs,
      override: view.override,
      can_cancel: view.canCancel,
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

    const { id } = await params
    const body = await request.json().catch(() => ({}))

    // Cancelling: the requester, their manager, an approver, the owner or IT,
    // with a reason (lib/request-decisions.ts). Audited.
    if (body.action === 'cancel') {
      const result = await cancelRequest({
        actor: { ...ctx, ip: getClientIp(request.headers) },
        requestId: id,
        reason: body.reason,
      })
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
      return NextResponse.json({ success: true })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (error) {
    console.error('Error updating request:', error)
    return NextResponse.json({ error: 'Failed to update request' }, { status: 500 })
  }
}
