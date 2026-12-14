import { NextRequest, NextResponse } from 'next/server'
import { conflict, fail, notFound, ok, serverError, unavailable } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { alertRecoveryActivity, recoveryRefusal, recoveryResetSignIn } from '@/lib/recovery'
import { requireRecoverySession } from '@/lib/recovery-guard'
import { isEmailConfigured } from '@/lib/email-settings'
import { mintToken, publicBaseUrl, publicUrlProblem } from '@/lib/setup-tokens'

type Params = { params: Promise<{ id: string }> }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * POST /api/v1/recovery/accounts/{id}/reset-sign-in: core's
 * recovery.reset_sign_in, the emergency account's first power. An owner's
 * or admin's sessions end and their password, two-factor and passkeys are
 * removed; an account that signs in with a password is emailed a
 * set-password link at the configured address (never shown here, because
 * the link would let the emergency account take the person's account).
 *
 * Nothing is removed unless that email is queued: with no email set up, no
 * public address, or a queue that refuses the message, the reset is rolled
 * back and the reply says why. Core audits it; every owner and admin is
 * alerted.
 */
export async function POST(request: NextRequest, { params }: Params) {
  const ctx = await requireRecoverySession(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  if (!UUID.test(id)) return notFound('Account not found')

  const client = await pool.connect()
  let ended: number
  try {
    await client.query('BEGIN')
    const target = await client.query<{ email: string; kind: string }>(
      `SELECT a.email, p.kind FROM accounts a JOIN sign_in_providers p ON p.id = a.sign_in_provider_id
        WHERE a.id = $1 AND a.organization_id = $2`,
      [id, ctx.orgId],
    )
    const needsLink = target.rows[0]?.kind === 'password'
    let baseUrl: string | null = null
    if (needsLink) {
      if (!(await isEmailConfigured())) {
        await client.query('ROLLBACK')
        return conflict(
          'Email is not set up, so the set-password link cannot be sent; nothing was changed. ' +
          'Move this owner onto single sign-on instead, or set up email first.',
        )
      }
      baseUrl = publicBaseUrl()
      if (!baseUrl) {
        await client.query('ROLLBACK')
        return unavailable(`${publicUrlProblem()} Nothing was changed.`)
      }
    }
    ended = await recoveryResetSignIn(client, ctx.sessionId, id)
    if (needsLink && baseUrl) {
      const link = await mintToken({
        userId: id, orgId: ctx.orgId, purpose: 'reset', createdBy: ctx.accountId, baseUrl, db: client,
      })
      if (!(await queueSetupLink(target.rows[0].email, link.url))) {
        await client.query('ROLLBACK')
        return unavailable('The set-password email could not be queued, so nothing was changed. Try again, or check Settings > Email.')
      }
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
  await alertRecoveryActivity(pool)
  return ok({ account_id: id, sessions_ended: ended })
}

/** Queue the set-password email; false when the queue did not take it. */
async function queueSetupLink(to: string, url: string): Promise<boolean> {
  try {
    const { queueEmail } = await import('@/lib/email-queue')
    const job = await queueEmail({
      to,
      subject: 'Aegis: set a new password',
      text: `Your Aegis sign-in was reset with the emergency account. Set a new password here: ${url}\n\nThe link works once.`,
      html: `<p>Your Aegis sign-in was reset with the emergency account.</p><p><a href="${url}">Set a new password</a>. The link works once.</p>`,
      type: 'password_reset',
      priority: 'critical',
    })
    return job != null
  } catch (err) {
    console.error('[recovery] setup link email failed:', err)
    return false
  }
}
