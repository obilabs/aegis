import { NextRequest, NextResponse } from 'next/server'
import { fail, notFound, ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { alertRecoveryActivity, recoveryGrantOwner, recoveryRefusal } from '@/lib/recovery'
import { requireRecoverySession } from '@/lib/recovery-guard'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/recovery/accounts/{id}/owner: core's recovery.owner.grant,
 * the emergency account's third power. Makes an existing admin of the
 * organization's own staff owner (active, verified, a day old, admin since
 * before this sign-in) while fewer than 2 active owners remain. Core audits
 * it; every owner and admin is alerted.
 */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requireRecoverySession(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const grant = await recoveryGrantOwner(client, ctx.sessionId, id)
    await client.query('COMMIT')
    await alertRecoveryActivity(pool)
    return ok({ ...grant, role_name: 'owner' })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const refusal = recoveryRefusal(error)
    if (refusal) return fail(refusal.status, refusal.code, refusal.message)
    return serverError('Failed to make the account owner', error)
  } finally {
    client.release()
  }
}
