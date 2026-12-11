import { requireUser } from '@/lib/access'
import { pool } from '@/lib/db'
import {
  REQUEST_HANDLING_LABELS,
  ROUTING_COLUMNS,
  ROUTING_JOIN,
  approverOf,
  decide,
  routingFromRow,
} from '@/lib/request-routing'
import { alreadyHoldsMessage, formDisplayValues, seatsHeldOnService } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET the pending service requests the current user decides.
 *
 * Each request is decided by its owner (the catalog item's or the
 * application's), or by IT (administrators and roles with triage) when the
 * application says so or there is no owner; see lib/request-routing.ts. Any
 * signed-in user may call this: an owner need not be staff, and the list
 * holds only requests they decide.
 *
 *   approvals  requests the user is the approver for
 *   waiting    (administrators only) requests waiting on an owner, which an
 *              administrator may decide in the owner's place with a reason
 *
 * ?count_only=true returns { count } of `approvals` (dashboard widget).
 */
export async function GET(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const countOnly = new URL(request.url).searchParams.get('count_only') === 'true'

    const result = await pool.query(`
      SELECT
        sr.id, sr.request_number, sr.status, sr.priority,
        sr.form_responses, sr.justification, sr.submitted_at,
        sr.total_cost,
        ci.name as item_name, ci.slug as item_slug, ci.icon as item_icon,
        ci.requires_approval, ci.request_form, sr.requester_id,
        CONCAT(req.first_name, ' ', req.last_name) as requester_name,
        req.email as requester_email,
        COALESCE((SELECT d.name FROM departments d WHERE d.id = req.department_id), req.department_legacy) as requester_department,
        req.title as requester_title,
        ${ROUTING_COLUMNS}
      FROM service_requests sr
      JOIN catalog_items ci ON sr.catalog_item_id = ci.id
      LEFT JOIN contacts req ON sr.requester_id = req.id
      ${ROUTING_JOIN}
      WHERE sr.organization_id = $1
        AND sr.status = 'pending_approval'
      ORDER BY sr.submitted_at ASC
    `, [ctx.orgId])

    const approvals: Record<string, unknown>[] = []
    const waiting: Record<string, unknown>[] = []
    for (const row of result.rows) {
      const routing = routingFromRow(row)
      const d = decide(routing, ctx)
      if (!d.allowed) continue
      const approver = approverOf(routing)
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(row)) if (!k.startsWith('rr_')) out[k] = v
      Object.assign(out, {
        decided_as: d.as,
        approver_kind: approver.kind,
        approver_name: approver.kind === 'owner' ? approver.name : null,
        application_name: routing.applicationName,
        service_name: routing.serviceName,
        owner_source: routing.ownerSource,
        request_handling: routing.handling,
        request_handling_label: REQUEST_HANDLING_LABELS[routing.handling],
        // The approver sees what the requester already holds on the service
        // (a warning, not a block) and application answers by name.
        already_holds_message: !countOnly && routing.serviceId
          ? alreadyHoldsMessage(row.requester_name, await seatsHeldOnService(ctx.orgId, row.requester_id, routing.serviceId))
          : null,
        form_display: countOnly ? {} : await formDisplayValues(ctx.orgId, parseJson(row.request_form), parseJson(row.form_responses)),
      })
      ;(d.as === 'admin_override' ? waiting : approvals).push(out)
    }

    if (countOnly) return NextResponse.json({ count: approvals.length })
    return NextResponse.json({ approvals, waiting })
  } catch (error) {
    console.error('Error fetching approvals:', error)
    return NextResponse.json({ error: 'Failed to fetch approvals' }, { status: 500 })
  }
}

function parseJson(v: unknown): unknown {
  if (typeof v !== 'string') return v
  try { return JSON.parse(v) } catch { return null }
}
