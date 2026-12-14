import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { badRequest, conflict, created, forbidden, noContent, notFound, ok, readJson, serverError, unavailable } from '@/lib/api-reply'
import { ACCOUNT_COLUMNS } from '@/lib/account-changes'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { isAdminRequest } from '@/lib/access'
import { getOrgId } from '@/lib/org'
import { alertRecoveryActivity, recoveryStatus } from '@/lib/recovery'
import { requireOwner } from '@/lib/recovery-guard'
import { mintToken, publicBaseUrl, publicUrlProblem } from '@/lib/setup-tokens'

/**
 * The emergency account (lib/recovery.ts).
 *
 *   GET    core's recovery.get: the account and when it was last tested, or
 *          null. Administrators.
 *   POST   an owner prepares one: { email } makes an account with no role,
 *          pinned to password, and replies with its set-password link.
 *   PUT    an owner makes a prepared account the emergency account:
 *          { account_id } or { email }. It must have two-factor or a passkey already;
 *          core checks the rest (no role, password, no API key, one per
 *          organization). Its sessions end, so it signs in again with its
 *          second factor.
 *   DELETE an owner removes it: { account_id } (core_remove_recovery_account);
 *          the account stays with no role, its sessions ended.
 *          To replace it, prepare another account, remove, then make.
 *
 * Every grant and removal is audited by core and alerts every owner and admin.
 */
const UUID = z.string().uuid()
const prepareBody = z.strictObject({ email: z.string().email().max(320) })
const accountBody = z.strictObject({ account_id: UUID })
const makeBody = z.union([z.strictObject({ account_id: UUID }), z.strictObject({ email: z.string().email().max(320) })])

export async function GET(request: NextRequest) {
  if (!(await isAdminRequest(request))) return forbidden('Administrators only.')
  try {
    return ok(await recoveryStatus(pool, await getOrgId()))
  } catch (error) {
    return serverError('Failed to read the emergency account', error)
  }
}

export async function POST(request: NextRequest) {
  const ctx = await requireOwner(request)
  if (ctx instanceof NextResponse) return ctx
  const raw = await readJson(request)
  if (raw instanceof NextResponse) return raw
  const parsed = prepareBody.safeParse(raw)
  if (!parsed.success) return badRequest('Give the email address of the emergency account.')
  const email = parsed.data.email.trim().toLowerCase()

  const taken = await pool.query(`SELECT 1 FROM accounts WHERE lower(email) = $1 AND status <> 'deleted'`, [email])
  if (taken.rows.length > 0) return conflict('An account with this email already exists. Use an address only the emergency account uses.')

  const baseUrl = publicBaseUrl()
  if (!baseUrl) return unavailable(publicUrlProblem())
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const person = await client.query(
      `INSERT INTO people (organization_id, person_type, first_name, last_name, email, created_by)
       VALUES ($1, 'staff', 'Emergency', 'access', $2, $3) RETURNING id`,
      [ctx.orgId, email, ctx.userId],
    )
    const acc = await client.query<{ id: string; provider_kind: string }>(
      `INSERT INTO accounts (organization_id, person_id, email, email_verified, status, created_by)
       VALUES ($1, $2, $3, true, 'invited', $4)
       RETURNING id, (SELECT kind FROM sign_in_providers WHERE id = accounts.sign_in_provider_id) AS provider_kind`,
      [ctx.orgId, person.rows[0].id, email, ctx.userId],
    )
    const accountId = acc.rows[0].id
    // The emergency account always signs in with a password, even at a
    // domain whose new accounts use single sign-on.
    if (acc.rows[0].provider_kind !== 'password') {
      await client.query(
        `SELECT core_set_sign_in_provider($1, (SELECT id FROM sign_in_providers WHERE organization_id = $2 AND kind = 'password'), $3)`,
        [accountId, ctx.orgId, ctx.userId],
      )
    }
    const link = await mintToken({
      userId: accountId, orgId: ctx.orgId, purpose: 'invite', createdBy: ctx.userId, baseUrl, db: client,
    })
    const account = (await client.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ac WHERE ac.id = $1`, [accountId])).rows[0]
    await client.query('COMMIT')
    logAudit({
      orgId: ctx.orgId, userId: ctx.userId, action: 'account.invite', actionCategory: 'create',
      entityType: 'user', entityId: accountId, entityName: email,
      newValues: { purpose: 'emergency_account' },
      actorIp: getClientIp(request.headers),
    })
    return created({ account, set_password_url: link.url, expires_at: link.expiresAt })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    return serverError('Failed to prepare the emergency account', error)
  } finally {
    client.release()
  }
}

export async function PUT(request: NextRequest) {
  const ctx = await requireOwner(request)
  if (ctx instanceof NextResponse) return ctx
  const raw = await readJson(request)
  if (raw instanceof NextResponse) return raw
  const parsed = makeBody.safeParse(raw)
  if (!parsed.success) return badRequest('Name the account (account_id or email).')
  const byId = 'account_id' in parsed.data
  const target = await pool.query<{ id: string; ready: boolean }>(
    `SELECT id, core_account_has_second_factor(id) AS ready FROM accounts
      WHERE ${byId ? 'id = $1' : 'lower(email) = lower($1)'} AND organization_id = $2 AND status <> 'deleted'`,
    [byId ? (parsed.data as { account_id: string }).account_id : (parsed.data as { email: string }).email.trim(), ctx.orgId],
  )
  if (target.rows.length === 0) return notFound('Account not found')
  const id = target.rows[0].id
  if (!target.rows[0].ready) {
    return conflict('Turn on two-factor or add a passkey for this account first: the emergency account cannot sign in without one.')
  }

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, core_recovery_role($2), $3)`,
      [id, ctx.orgId, ctx.userId],
    )
    // It signs in again, with its second factor, as the emergency account.
    await client.query(`SELECT core_end_account_sessions($1, $2, 'revoked')`, [id, ctx.userId])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    const code = (error as { code?: string }).code
    if (code === '42501' || code === '23514' || code === '23505') {
      return conflict('This account cannot be the emergency account: it must be active, hold no role, sign in with a password and have no API key, and the organization may have only one.')
    }
    return serverError('Failed to make the emergency account', error)
  } finally {
    client.release()
  }
  await alertRecoveryActivity(pool)
  return ok(await recoveryStatus(pool, ctx.orgId))
}

export async function DELETE(request: NextRequest) {
  const ctx = await requireOwner(request)
  if (ctx instanceof NextResponse) return ctx
  const raw = await readJson(request)
  if (raw instanceof NextResponse) return raw
  const parsed = accountBody.safeParse(raw)
  if (!parsed.success) return badRequest('Name the account (account_id).')
  const exists = await pool.query(
    `SELECT 1 FROM accounts WHERE id = $1 AND organization_id = $2 AND core_account_holds_recovery(id)`,
    [parsed.data.account_id, ctx.orgId],
  )
  if (exists.rows.length === 0) return notFound('That account is not the emergency account.')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT core_remove_recovery_account($1, $2)', [ctx.userId, parsed.data.account_id])
    // The account stays, with no role; its sessions end.
    await client.query(`SELECT core_end_account_sessions($1, $2, 'revoked')`, [parsed.data.account_id, ctx.userId])
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    if ((error as { code?: string }).code === '42501') return forbidden('Only an owner removes the emergency account.')
    return serverError('Failed to remove the emergency account', error)
  } finally {
    client.release()
  }
  await alertRecoveryActivity(pool)
  return noContent()
}
