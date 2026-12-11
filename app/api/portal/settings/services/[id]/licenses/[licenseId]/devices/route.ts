import { allows, requireStaff } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { requireAdmin } from '@/lib/require-admin'
import { getLicense, giveDeviceSeat, listDeviceSeats, seatsLabel, takeBackDeviceSeat } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'

/**
 * The devices holding a device license (migration 113): each a
 * device_license link from an asset.
 *
 *   GET     staff    { devices, canEdit }
 *   POST    admins   { assetId, confirm_no_free_seat? }  give the asset a seat
 *   DELETE  admins   { assetId }                          take it back
 *
 * With no seat free, POST answers 409 with needs_confirm, as giving a
 * person a seat does. The rules are in giveDeviceSeat() in lib/services.ts;
 * a seat given or taken back is audited by the database with the actor.
 */

type Params = { params: Promise<{ id: string; licenseId: string }> }
const notFound = () => NextResponse.json({ error: 'License not found' }, { status: 404 })

export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id, licenseId } = await params
    const license = await getLicense(ctx.orgId, id, licenseId)
    if (!license) return notFound()
    const devices = license.assigned_to === 'devices' ? await listDeviceSeats(ctx.orgId, license.id) : []
    return NextResponse.json({ devices, canEdit: allows(ctx.perms, { level: 'admin' }) })
  } catch (error) {
    console.error('Error listing device seats:', error)
    return NextResponse.json({ error: 'Failed to load the devices' }, { status: 500 })
  }
}

export async function POST(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, licenseId } = await params
    const body = await request.json().catch(() => ({}))
    const result = await giveDeviceSeat({
      orgId: admin.orgId,
      serviceId: id,
      licenseId,
      assetId: body?.assetId,
      confirmNoFreeSeat: body?.confirm_no_free_seat === true,
      actor: { userId: admin.userId, ip: getClientIp(request.headers) },
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.error, needs_confirm: result.needsConfirm === true }, { status: result.status })
    }
    return NextResponse.json({ success: true, seats: seatsLabel(result.license) }, { status: 201 })
  } catch (error) {
    const e = error as { code?: string; message?: string }
    if (e?.code === '23000' && e.message?.startsWith('item_links: ')) {
      return NextResponse.json({ error: e.message.slice('item_links: '.length) }, { status: 400 })
    }
    console.error('Error giving a device seat:', error)
    return NextResponse.json({ error: 'Failed to give the seat' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const { id, licenseId } = await params
    const license = await getLicense(admin.orgId, id, licenseId)
    if (!license) return notFound()
    const body = await request.json().catch(() => ({}))
    const removed = await takeBackDeviceSeat({
      orgId: admin.orgId, licenseId: license.id, assetId: body?.assetId,
      actor: { userId: admin.userId, ip: getClientIp(request.headers) },
    })
    if (!removed) return NextResponse.json({ error: 'That asset does not hold this license' }, { status: 404 })
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Error taking back a device seat:', error)
    return NextResponse.json({ error: 'Failed to take the seat back' }, { status: 500 })
  }
}
