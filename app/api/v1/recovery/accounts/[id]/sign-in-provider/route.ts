import { NextRequest, NextResponse } from 'next/server'
import { fail, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'
import { ACCOUNT_COLUMNS } from '@/lib/account-changes'
import { pool } from '@/lib/db'
import { alertRecoveryActivity, recoveryRefusal, recoverySetOwnerProvider } from '@/lib/recovery'
import { requireRecoverySession } from '@/lib/recovery-guard'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * PUT /api/v1/recovery/accounts/{id}/sign-in-provider: core's
 * recovery.sign_in_provider.set, the emergency account's second power. An
 * owner moves to the enabled provider of their own email domain's rule
 * (single sign-on), or back to password; their sessions end. Core audits
 * it; every owner and admin is alerted.
 */
export async function PUT(request: NextRequest, { params }: Params) {
  const ctx = await requireRecoverySession(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')
  const body = await readCoreBody(request, 'recovery.sign_in_provider.set')
  if (body instanceof NextResponse) return body

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await recoverySetOwnerProvider(client, ctx.sessionId, id, body.sign_in_provider_id)
    const account = (await client.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ac WHERE ac.id = $1`, [id])).rows[0]
    await client.query('COMMIT')
    await alertRecoveryActivity(pool)
    return ok(account)
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const refusal = recoveryRefusal(error)
    if (refusal) return fail(refusal.status, refusal.code, refusal.message)
    return serverError('Failed to change the sign-in provider', error)
  } finally {
    client.release()
  }
}
