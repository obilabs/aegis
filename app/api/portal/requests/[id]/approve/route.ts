import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { decideRequest } from '@/lib/request-decisions'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Approve a service request. Decided by the request's owner, by IT when the
 * application says so or there is no owner, or by an administrator in the
 * owner's place with a reason (audited as an override). See
 * lib/request-routing.ts.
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

    // The fulfilment ticket; its assignee follows the same rules.
    try {
      const { createFulfillmentTicket } = await import('@/lib/fulfillment')
      await createFulfillmentTicket(id, ctx.orgId)
    } catch (err) {
      console.error('Error creating fulfillment ticket:', err)
    }

    return NextResponse.json({ success: true, decided_as: result.decidedAs })
  } catch (error) {
    console.error('Error approving request:', error)
    return NextResponse.json({ error: 'Failed to approve request' }, { status: 500 })
  }
}
