import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { notifySeatGiven } from '@/lib/request-decisions'
import { isIt } from '@/lib/request-routing'
import { giveSeat, seatsLabel } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * Give the requester a seat on one license of the request's service, when
 * fulfilling it. IT only (administrators and roles with triage, as in
 * lib/request-routing.ts). Body: { license_id, confirm_no_free_seat? }.
 * With no seat free the answer is 409 with needs_confirm and the message to
 * show; sending it again with confirm_no_free_seat gives the seat. The rules
 * are in giveSeat() in lib/services.ts.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireUser(request)
    if (ctx instanceof NextResponse) return ctx
    if (!isIt(ctx.perms)) {
      return NextResponse.json({ error: 'Seats are given by IT' }, { status: 403 })
    }

    const { id } = await params
    const body = await request.json().catch(() => ({}))
    const result = await giveSeat({
      orgId: ctx.orgId,
      requestId: id,
      licenseId: body?.license_id,
      confirmNoFreeSeat: body?.confirm_no_free_seat === true,
      actor: { userId: ctx.userId, ip: getClientIp(request.headers) },
    })
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, needs_confirm: result.needsConfirm === true },
        { status: result.status },
      )
    }
    await notifySeatGiven(ctx.orgId, id, result.license.name, result.serviceName)
    return NextResponse.json({
      success: true,
      license_id: result.license.id,
      license_name: result.license.name,
      service_name: result.serviceName,
      seats: seatsLabel(result.license),
    })
  } catch (error) {
    console.error('Error giving a seat:', error)
    return NextResponse.json({ error: 'Failed to give a seat' }, { status: 500 })
  }
}
