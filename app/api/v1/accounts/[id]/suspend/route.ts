import { NextRequest, NextResponse } from 'next/server'
import { notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'
import { changeAccount, isRefusal, loadAccount } from '@/lib/account-changes'
import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { RELEASED_SEATS_HEADER, releasedSeatsHeader } from '@/lib/released-seats'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/accounts/{id}/suspend: core accounts.suspend. Needs
 * accounts:write and the account rules (lib/account-changes.ts). The
 * account's sessions end and the seats its person holds go back; those are
 * in the X-Aegis-Released-Seats header (lib/released-seats.ts).
 */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')
  const body = await readCoreBody(request, 'accounts.suspend')
  if (body instanceof NextResponse) return body
  try {
    const done = await changeAccount(request, ctx, id, {
      kind: 'suspend', reason: body.suspended_reason, until: body.suspended_until ?? null, archived: body.is_archived ?? false,
    })
    if (isRefusal(done)) return done
    return ok(await loadAccount(pool, id, ctx.orgId), { headers: { [RELEASED_SEATS_HEADER]: releasedSeatsHeader(done.released) } })
  } catch (error) {
    console.error('Error suspending account:', error)
    return serverError('Failed to suspend the account')
  }
}
