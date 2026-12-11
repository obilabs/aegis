import { requireUser } from '@/lib/access'
import { getClientIp } from '@/lib/audit'
import { createStandIn, myStandIns } from '@/lib/stand-ins'
import { NextRequest, NextResponse } from 'next/server'

/**
 * My Account > "Away? Choose a stand-in": the signed-in user's OWN stand-in
 * for their approvals (lib/stand-ins.ts; the same table and checks as
 * Settings > Delegation).
 *
 *   GET   { standIns, standingInFor, people }
 *   POST  { delegate_id, starts_at, ends_at, reason? }  creates one, approvals
 *         only, with the caller as the person away. Nobody sets a stand-in
 *         for someone else here.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    return NextResponse.json(await myStandIns(ctx.orgId, ctx.userId))
  } catch (error) {
    console.error('Error loading stand-ins:', error)
    return NextResponse.json({ error: 'Failed to load stand-ins' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const body = await request.json().catch(() => null)
    if (!body || typeof body.delegate_id !== 'string' || typeof body.starts_at !== 'string' || typeof body.ends_at !== 'string') {
      return NextResponse.json({ error: 'Choose who stands in, from when and until when' }, { status: 400 })
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    const result = await createStandIn({
      orgId: ctx.orgId,
      delegatorId: ctx.userId,
      delegateId: body.delegate_id,
      delegationType: 'approvals',
      actions: null,
      startsAt: body.starts_at,
      endsAt: body.ends_at,
      notifyOnAction: true,
      reason: reason || null,
      createdBy: ctx.userId,
      selfService: true,
      actorIp: getClientIp(request.headers),
    })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ id: result.row.id }, { status: 201 })
  } catch (error) {
    console.error('Error creating stand-in:', error)
    return NextResponse.json({ error: 'Failed to save the stand-in' }, { status: 500 })
  }
}
