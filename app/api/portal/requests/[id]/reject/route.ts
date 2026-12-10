import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { decideRequest } from '@/lib/request-decisions'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Reject a service request, with a reason. Decided by the same people who
 * may approve it (lib/request-routing.ts); an administrator rejecting in the
 * owner's place is audited as an override.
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
      decision: 'reject',
      reason: body?.reason,
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

    return NextResponse.json({ success: true, decided_as: result.decidedAs })
  } catch (error) {
    console.error('Error rejecting request:', error)
    return NextResponse.json({ error: 'Failed to reject request' }, { status: 500 })
  }
}
