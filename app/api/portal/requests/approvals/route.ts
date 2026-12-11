import { requireUser } from '@/lib/access'
import { approvalView, waitingRequests } from '@/lib/request-decisions'
import { STEP_KIND_LABELS, decideStep, routeReasonText, type StepKind } from '@/lib/request-routing'
import { alreadyHoldsMessage, formDisplayValues, seatsHeldOnService } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * GET the service requests whose waiting step the current user decides.
 *
 * Each step's approver was recorded when the step started (the manager, the
 * owner, or IT; lib/request-routing.ts). Any signed-in user may call this: an
 * approver need not be staff, and the list holds only steps they decide.
 *
 *   approvals  steps the user decides: as the approver, as the approver's
 *              stand-in (Settings > Delegation), or as IT for an IT step
 *   waiting    (IT only) steps waiting on someone else, which IT may decide
 *              in their place with a reason; each carries the warning to show
 *              (who, which step it skips, what follows, the cost)
 *
 * Nobody sees their own request here. ?count_only=true returns { count } of
 * `approvals` (dashboard widget).
 */
export async function GET(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const countOnly = new URL(request.url).searchParams.get('count_only') === 'true'
    const rows = await waitingRequests(ctx)

    const approvals: Record<string, unknown>[] = []
    const waiting: Record<string, unknown>[] = []
    for (const row of rows) {
      const kind: StepKind = row.approver_kind ?? 'it'
      const d = decideStep(
        { kind, approverUserId: row.approver_id, approverName: row.approver_name },
        { userId: ctx.userId, contactId: row.actor_contact_id ?? null, perms: ctx.perms, standsIn: row.stands_in === true },
        { userId: row.requester_user_id, contactId: row.requester_id },
      )
      if (!d.allowed) continue
      if (countOnly) {
        if (d.as !== 'it_override') approvals.push(row)
        continue
      }
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(row)) if (!k.startsWith('rr_')) out[k] = v
      Object.assign(out, {
        decided_as: d.as,
        step_kind_label: STEP_KIND_LABELS[kind],
        why: routeReasonText(row.route_reason, row.approver_name),
        application_name: row.rr_application_name,
        service_name: row.rr_service_name,
        override: d.as === 'it_override' ? (await approvalView(ctx, row.id))?.override ?? null : null,
        // The approver sees what the requester already holds on the service
        // (a warning, not a block) and application answers by name.
        already_holds_message: row.rr_service_id
          ? alreadyHoldsMessage(row.requester_name, await seatsHeldOnService(ctx.orgId, row.requester_id, row.rr_service_id))
          : null,
        form_display: await formDisplayValues(ctx.orgId, parseJson(row.request_form), parseJson(row.form_responses)),
      })
      ;(d.as === 'it_override' ? waiting : approvals).push(out)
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
