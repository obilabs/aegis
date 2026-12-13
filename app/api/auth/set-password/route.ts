import { NextRequest, NextResponse } from 'next/server'
import { pool } from '@/lib/db'
import { consumeToken } from '@/lib/setup-tokens'
import { hashPassword } from '@/lib/password'
import { z } from 'zod'

/**
 * POST /api/auth/set-password  { token, password }
 *
 * The bootstrap credential path (spec: admin-password-onboarding). A user
 * redeems a one-time invite/reset link and sets their OWN password — no admin
 * ever knows it. AUTH IS THE TOKEN: this route is intentionally outside the
 * portal session guard. Errors are generic so token validity can't be probed.
 */
const schema = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(8).max(128),
})

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  const { token, password } = parsed.data

  // Single-use consume (atomic). Any invalid/expired/used token → one generic
  // error.
  const consumed = await consumeToken(token)
  if (!consumed) {
    return NextResponse.json(
      { error: 'This link is invalid or has expired. Ask an administrator for a new one.' },
      { status: 400 },
    )
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // The token names the account; its sign-in rows are core's auth_accounts
    // (provider 'credential') and auth_sessions.
    const accountId = consumed.userId
    const hashed = await hashPassword(password)
    await client.query(
      `INSERT INTO auth_accounts (account_id, provider_id, provider_account_id, password)
       VALUES ($1, 'credential', $3, $2)
       ON CONFLICT (provider_id, provider_account_id)
       DO UPDATE SET password = EXCLUDED.password, updated_at = now()`,
      // provider_account_id is the account id as text: its own parameter,
      // because one parameter cannot be both uuid and text.
      [accountId, hashed, String(accountId)],
    )
    // An invited account becomes active once it has a password; a suspended
    // one stays suspended.
    await client.query(
      `UPDATE accounts SET status = 'active', email_verified = true WHERE id = $1 AND status = 'invited'`,
      [accountId],
    )

    // Drop any existing sessions — a reset must not leave old sessions valid.
    await client.query(`DELETE FROM auth_sessions WHERE account_id = $1`, [accountId])

    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK')
    console.error('[set-password] failed:', err)
    return NextResponse.json({ error: 'Could not set password.' }, { status: 500 })
  } finally {
    client.release()
  }

  // The user now signs in with their new password (front-end redirects to login).
  return NextResponse.json({ success: true, email: consumed.email })
}
