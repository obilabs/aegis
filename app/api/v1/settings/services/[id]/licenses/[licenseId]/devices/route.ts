import { allows, requirePermission } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { requireAdmin } from '@/lib/require-admin'
import { getLicense, giveDeviceSeat, listDeviceSeats, seatsLabel, takeBackDeviceSeat } from '@/lib/services'
import { NextRequest, NextResponse } from 'next/server'
import { created, fail, ok, refuse, serverError } from '@/lib/api-reply'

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
const notFound = () => fail(404, 'not_found', 'License not found')

export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'settings:read')
  if (ctx instanceof NextResponse) return ctx
  try {
    const { id, licenseId } = await params
    const license = await getLicense(ctx.orgId, id, licenseId)
    if (!license) return notFound()
    const devices = license.assigned_to === 'devices' ? await listDeviceSeats(ctx.orgId, license.id) : []
    return ok({ devices, canEdit: allows(ctx.perms, { level: 'admin' }) })
  } catch (error) {
    console.error('Error listing device seats:', error)
    return serverError('Failed to load the devices', error)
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
      return refuse(result.status, result.error, { needs_confirm: result.needsConfirm === true })
    }
    return created({ success: true, seats: seatsLabel(result.license) })
  } catch (error) {
    const e = error as { code?: string; message?: string }
    if (e?.code === '23000' && e.message?.startsWith('item_links: ')) {
      return fail(400, 'invalid_request', e.message.slice('item_links: '.length))
    }
    console.error('Error giving a device seat:', error)
    return serverError('Failed to give the seat', error)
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
    if (!removed) return fail(404, 'not_found', 'That asset does not hold this license')
    return ok({ success: true })
  } catch (error) {
    console.error('Error taking back a device seat:', error)
    return serverError('Failed to take the seat back', error)
  }
}
