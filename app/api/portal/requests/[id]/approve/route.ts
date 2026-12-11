import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { decideRequest } from '@/lib/request-decisions'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Approve the waiting step of a service request: by its approver, their
 * stand-in, IT for an IT step, or IT in the approver's place with a reason
 * (audited). When it was the last step the request is approved and the
 * fulfilment ticket is created; otherwise the next step starts. See
 * lib/request-routing.ts and lib/request-decisions.ts.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireUser(request)
    if (ctx instanceof NextResponse) return ctx

    const { id } = await params
    const body = await request.json().catch(() => ({}))

    const result = await decideRequest({
      actor: { ...ctx, ip: getClientIp(request.headers) },
      requestId: id,
      decision: 'approve',
      reason: body?.reason,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    // The fulfilment ticket, once every step has approved; its assignee
    // follows the service's request handling.
    if (result.outcome === 'approved') {
      try {
        const { createFulfillmentTicket } = await import('@/lib/fulfillment')
        await createFulfillmentTicket(id, ctx.orgId)
      } catch (err) {
        console.error('Error creating fulfillment ticket:', err)
      }
    }

    return NextResponse.json({ success: true, decided_as: result.decidedAs, outcome: result.outcome })
  } catch (error) {
    console.error('Error approving request:', error)
    return NextResponse.json({ error: 'Failed to approve request' }, { status: 500 })
  }
}
