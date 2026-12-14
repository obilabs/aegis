import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { badRequest, conflict, created, notFound, readJson, serverError, unavailable } from '@/lib/api-reply'
import { ACCOUNT_COLUMNS, refuse } from '@/lib/account-changes'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { accountCanGrantRoles, accountWriteRefusal, decideRoleOnCreate, lookupRole } from '@/lib/role-grants'
import { setAccountRoles } from '@/lib/role-store'
import { mintToken, publicBaseUrl, publicUrlProblem } from '@/lib/setup-tokens'
import { pinForNewAccount } from '@/lib/sign-in'

/**
 * POST /api/v1/accounts/invitations: invite someone. Creates an `invited`
 * account for an existing person (`person_id`) or a new one from the form,
 * optionally with a role, and replies with a one-time set-password link, so
 * no administrator ever knows the password. At a domain whose new accounts
 * sign in with Google (core's domain rule) the account is active at once and
 * pinned to Google, and the reply says so (`sign_in_with`) with no link. An Aegis endpoint (core's
 * accounts.create has no role, MSP origin or link). Needs accounts:write.
 *
 * Principle 1 (lib/role-grants.ts): the role is never an administrator role,
 * and only an owner or admin gives a role at all. An account provisioned for
 * an MSP firm's staff names the pairing (`msp_pairing_key_id`), so revoking
 * the pairing later disables it (lib/cascade-revoke.ts).
 */
const invitationBody = z.strictObject({
  email: z.string().email().max(320),
  person_id: z.string().uuid().nullable().optional(),
  first_name: z.string().trim().min(1).max(100).optional(),
  last_name: z.string().trim().min(1).max(100).optional(),
  person_type: z.enum(['staff', 'contact']).optional(),
  company_id: z.string().uuid().nullable().optional(),
  department_id: z.string().uuid().nullable().optional(),
  job_title_id: z.string().uuid().nullable().optional(),
  location_id: z.string().uuid().nullable().optional(),
  work_phone: z.string().max(50).nullable().optional(),
  role_id: z.string().uuid().nullable().optional(),
  msp_pairing_key_id: z.string().uuid().nullable().optional(),
  user_origin: z.enum(['msp_provisioned', 'customer_native', 'customer_linked_to_msp']).optional(),
}).refine(b => b.person_id || (b.first_name && b.last_name), {
  message: 'Name an existing person or give a first and last name',
})

export async function POST(request: NextRequest) {
  const ctx = await requirePermission(request, 'accounts:write')
  if (ctx instanceof NextResponse) return ctx
  const orgId = ctx.orgId
  const raw = await readJson(request)
  if (raw instanceof NextResponse) return raw
  const parsed = invitationBody.safeParse(raw)
  if (!parsed.success) {
    return badRequest('The request body does not match this endpoint.',
      parsed.error.issues.map(i => ({ path: i.path.join('.'), message: i.message })))
  }
  const data = parsed.data
  // Emails are stored lowercase, as Better Auth looks them up.
  const email = data.email.trim().toLowerCase()

  try {
    if (data.role_id) {
      const role = await lookupRole(data.role_id, orgId)
      if (!role) return badRequest('Role not found')
      const decision = decideRoleOnCreate({
        roleIsAdmin: role.adminAccess,
        actorCanGrant: await accountCanGrantRoles(ctx.userId),
      })
      if (!decision.ok) return refuse(decision.status, decision.error)
    }

    const taken = await pool.query(
      `SELECT id FROM accounts WHERE lower(email) = lower($1) AND status <> 'deleted'`, [email])
    if (taken.rows.length > 0) return conflict('An account with this email already exists')

    // A set-password link points only at the configured address.
    const baseUrl = publicBaseUrl()
    if (!baseUrl) return unavailable(publicUrlProblem())
    const client = await pool.connect()
    let account: Record<string, unknown>
    let origin: 'msp_provisioned' | 'customer_native' | 'customer_linked_to_msp'
    let signInWith = 'credential'
    try {
      await client.query('BEGIN')
      let personId = data.person_id || null
      if (personId) {
        const person = await client.query(
          `SELECT 1 FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`, [personId, orgId])
        if (person.rows.length === 0) {
          await client.query('ROLLBACK')
          return notFound('Person not found')
        }
      } else {
        const personType = data.person_type ?? 'staff'
        const ins = await client.query(
          `INSERT INTO people (organization_id, person_type, first_name, last_name, email,
                               department_id, job_title_id, location_id, company_id, work_phone, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [orgId, personType, data.first_name!.trim(), data.last_name!.trim(), email,
            data.department_id || null, data.job_title_id || null, data.location_id || null,
            personType === 'contact' ? data.company_id || null : null, data.work_phone?.trim() || null, ctx.userId],
        )
        personId = ins.rows[0].id
      }

      // A pairing means MSP-provisioned unless the caller says the person is
      // the customer's own employee using the MSP's sign-in.
      origin = data.user_origin ?? (data.msp_pairing_key_id ? 'msp_provisioned' : 'customer_native')

      // A domain whose new accounts sign in with an outside provider (core's
      // domain rule, e.g. Google): the account is pinned to it and active at
      // once, and there is no password to set.
      signInWith = await pinForNewAccount(client, orgId, email) ?? 'credential'
      const acc = await client.query(
        `INSERT INTO accounts (organization_id, person_id, email, email_verified, status, created_by)
         VALUES ($1, $2, $3, true, $5, $4) RETURNING id`,
        [orgId, personId, email, ctx.userId, signInWith === 'credential' ? 'invited' : 'active'],
      )
      const accountId = acc.rows[0].id as string
      if (origin !== 'customer_native' || data.msp_pairing_key_id) {
        await client.query(
          `INSERT INTO aegis_account_details (account_id, user_origin, msp_pairing_key_id) VALUES ($1, $2, $3)`,
          [accountId, origin, data.msp_pairing_key_id || null],
        )
      }
      if (data.role_id) await setAccountRoles(client, accountId, [data.role_id], ctx.userId)
      account = (await client.query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts ac WHERE ac.id = $1`, [accountId])).rows[0]
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }

    const invite = signInWith === 'credential'
      ? await mintToken({
        userId: account.id as string, orgId, purpose: 'invite', createdBy: ctx.userId, baseUrl,
      })
      : null
    logAudit({
      orgId, userId: ctx.userId, action: 'account.invite', actionCategory: 'create',
      entityType: 'user', entityId: account.id as string, entityName: email,
      newValues: { person_id: account.person_id, role_id: data.role_id ?? null, user_origin: origin },
      actorIp: getClientIp(request.headers),
    })
    return created({
      account, user_origin: origin, sign_in_with: signInWith,
      set_password_url: invite?.url ?? null, expires_at: invite?.expiresAt ?? null,
    })
  } catch (error) {
    // Core's grant rules, the MSP origin check and unknown or taken rows
    // answer with a fixed message (lib/role-grants.ts), never a 500.
    const refusal = accountWriteRefusal(error)
    if (refusal) return refuse(refusal.status, refusal.message)
    console.error('Error inviting:', error)
    return serverError('Failed to create the invitation')
  }
}
