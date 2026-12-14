import { NextRequest, NextResponse } from 'next/server'
import { fail, notFound, ok, serverError } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { alertRecoveryActivity, recoveryRefusal, recoveryResetSignIn } from '@/lib/recovery'
import { requireRecoverySession } from '@/lib/recovery-guard'
import { mintToken, publicBaseUrl } from '@/lib/setup-tokens'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/recovery/accounts/{id}/reset-sign-in: core's
 * recovery.reset_sign_in, the emergency account's first power. An owner's
 * or admin's sessions end and their password, two-factor and passkeys are
 * removed; an account that signs in with a password is emailed a
 * set-password link (never shown here). Core audits it; every owner and
 * admin is alerted.
 */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requireRecoverySession(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')

  const client = await pool.connect()
  let ended: number
  let mail: { to: string; url: string } | null = null
  try {
    await client.query('BEGIN')
    ended = await recoveryResetSignIn(client, ctx.sessionId, id)
    const target = await client.query<{ email: string; kind: string }>(
      `SELECT a.email, p.kind FROM accounts a JOIN sign_in_providers p ON p.id = a.sign_in_provider_id WHERE a.id = $1`,
      [id],
    )
    if (target.rows[0]?.kind === 'password') {
      const link = await mintToken({
        userId: id, orgId: ctx.orgId, purpose: 'reset', createdBy: ctx.accountId, baseUrl: publicBaseUrl(request), db: client,
      })
      mail = { to: target.rows[0].email, url: link.url }
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const refusal = recoveryRefusal(error)
    if (refusal) return fail(refusal.status, refusal.code, refusal.message)
    return serverError('Failed to reset the sign-in', error)
  } finally {
    client.release()
  }
  if (mail) await sendSetupLink(mail.to, mail.url)
  await alertRecoveryActivity(pool)
  return ok({ account_id: id, sessions_ended: ended })
}

async function sendSetupLink(to: string, url: string): Promise<void> {
  try {
    const { queueEmail } = await import('@/lib/email-queue')
    await queueEmail({
      to,
      subject: 'Aegis: set a new password',
      text: `Your Aegis sign-in was reset with the emergency account. Set a new password here: ${url}\n\nThe link works once.`,
      html: `<p>Your Aegis sign-in was reset with the emergency account.</p><p><a href="${url}">Set a new password</a>. The link works once.</p>`,
      type: 'password_reset',
      priority: 'critical',
    })
  } catch (err) {
    console.error('[recovery] setup link email failed:', err)
  }
}
