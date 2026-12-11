import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { endStandIn } from '@/lib/stand-ins'
import { NextRequest, NextResponse } from 'next/server'

/** End one of the caller's own stand-ins (the caller is the person away). */
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id } = await params
    const result = await endStandIn({ orgId: ctx.orgId, id, actorId: ctx.userId, ownOnly: true, actorIp: getClientIp(request.headers) })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error ending stand-in:', error)
    return NextResponse.json({ error: 'Failed to end the stand-in' }, { status: 500 })
  }
}
