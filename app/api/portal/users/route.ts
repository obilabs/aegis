import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId, getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { accountCanGrantRoles, accountWriteRefusal, decideRoleOnCreate, lookupRole } from '@/lib/role-grants'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { personTypeFor } from '@/lib/people-sql'
import { setAccountRoles } from '@/lib/role-store'
import { mintToken, publicBaseUrl } from '@/lib/setup-tokens'

const createUserSchema = z.object({
  email: z.string().email(),
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  role_id: z.string().uuid().optional().nullable(),
  contact_id: z.string().uuid().optional().nullable(),
  // Inline contact fields (used when contact_id is not provided)
  contact_type: z.enum(['employee', 'customer', 'vendor', 'partner']).optional(),
  department_id: z.string().uuid().optional().nullable(),
  job_title_id: z.string().uuid().optional().nullable(),
  location_id: z.string().uuid().optional().nullable(),
  company_id: z.string().uuid().optional().nullable(),
  phone: z.string().max(50).optional().nullable(),
  // Cascade-revocation provisioning fields (msp-cascade-revocation spec).
  // When an admin marks a new user as provisioned by an MSP firm, both
  // are set together. Revoking that MSP's pairing later cascades and
  // disables this user. When unset, the user is customer_native — safe
  // default.
  msp_pairing_key_id: z.string().uuid().optional().nullable(),
  user_origin: z
    .enum(['msp_provisioned', 'customer_native', 'customer_linked_to_msp'])
    .optional(),
})

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const orgId = await getOrgId()
    const url = new URL(request.url)
    const assignableOnly = url.searchParams.get('assignable') === 'true'
    // all=true (Settings > Users): every account that is not deleted.
    const statusFilter = url.searchParams.get('all') === 'true' ? `ac.status <> 'deleted'` : `ac.status = 'active'`

    // assignable=true: only accounts whose roles see more than their own tickets.
    const assignableFilter = assignableOnly ? `AND aegis_account_ticket_access(ac.id) <> 'own'` : ''

    const result = await pool.query(`
      SELECT
        ac.id,
        ac.email,
        p.first_name,
        p.last_name,
        p.preferred_name,
        (SELECT ar.role_id FROM account_roles ar JOIN roles r ON r.id = ar.role_id
          WHERE ar.account_id = ac.id ORDER BY r.is_built_in DESC, r.name LIMIT 1) AS role_id,
        (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM account_roles ar JOIN roles r ON r.id = ar.role_id
          WHERE ar.account_id = ac.id) AS role_name,
        ac.status,
        ac.person_id AS contact_id,
        ac.last_sign_in_at AS last_login_at,
        ac.created_at,
        CASE WHEN p.person_type = 'staff' THEN 'employee'
             WHEN co.company_type IN ('vendor', 'partner') THEN co.company_type
             ELSE 'customer' END AS contact_type,
        p.department_id,
        d.name as department_name,
        p.job_title_id,
        jt.name as job_title_name
      FROM accounts ac
      JOIN people p ON p.id = ac.person_id
      LEFT JOIN companies co ON co.id = p.company_id
      LEFT JOIN departments d ON p.department_id = d.id
      LEFT JOIN job_titles jt ON p.job_title_id = jt.id
      WHERE ac.organization_id = $1 AND ${statusFilter} ${assignableFilter}
      ORDER BY p.first_name ASC, p.last_name ASC
    `, [orgId])

    return NextResponse.json({ users: result.rows })
  } catch (error) {
    console.error('Error fetching users:', error)
    return NextResponse.json({ error: 'Failed to fetch users' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // Authorization (audit 2026-07-23): creating a user provisions a
    // loginable account with a caller-chosen role_id. Without this guard any
    // authenticated user could create an admin account (privilege
    // escalation). Requires the accounts:write permission (or admin).
    if (!(await hasPermission(ctx.userId, 'accounts:write'))) {
      return NextResponse.json(
        { error: 'Requires the accounts:write permission' },
        { status: 403 },
      )
    }

    const orgId = ctx.orgId
    const body = await request.json()
    const parsed = createUserSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data
    // Emails are stored lowercase, as Better Auth looks them up.
    const email = data.email.trim().toLowerCase()

    // Principle 1 (lib/role-grants.ts): account creation never carries an
    // administrator role, whoever the caller is. Admin access is granted
    // afterwards by an existing admin through PATCH /api/portal/users/[id],
    // which is audited.
    if (data.role_id) {
      const role = await lookupRole(data.role_id, orgId)
      if (!role) {
        return NextResponse.json({ error: 'Role not found' }, { status: 400 })
      }
      const decision = decideRoleOnCreate({
        roleIsAdmin: role.adminAccess,
        actorCanGrant: await accountCanGrantRoles(ctx.userId),
      })
      if (!decision.ok) {
        return NextResponse.json({ error: decision.error }, { status: decision.status })
      }
    }

    // Check email isn't already taken
    const existingUser = await pool.query(
      `SELECT id FROM accounts WHERE lower(email) = lower($1) AND status <> 'deleted'`,
      [email]
    )
    if (existingUser.rows.length > 0) {
      return NextResponse.json({ error: 'A user with this email already exists' }, { status: 409 })
    }

    const client = await pool.connect()
    try {
      await client.query('BEGIN')

      let contactId = data.contact_id || null
      if (contactId) {
        // An existing person of this organization who is not deleted.
        const person = await client.query(
          `SELECT 1 FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
          [contactId, orgId],
        )
        if (person.rowCount === 0) {
          await client.query('ROLLBACK')
          return NextResponse.json({ error: 'Person not found' }, { status: 404 })
        }
      }

      // The account's person: an existing one, or a new one from the form.
      if (!contactId) {
        const personType = personTypeFor(data.contact_type || 'employee')
        const contactResult = await client.query(`
          INSERT INTO people (
            organization_id, person_type, first_name, last_name, email,
            department_id, job_title_id, location_id, company_id, work_phone, created_by
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
          RETURNING id
        `, [
          orgId,
          personType,
          data.first_name.trim(),
          data.last_name.trim(),
          email,
          data.department_id || null,
          data.job_title_id || null,
          data.location_id || null,
          personType === 'contact' ? data.company_id || null : null,
          data.phone?.trim() || null,
          ctx.userId,
        ])
        contactId = contactResult.rows[0].id
      }

      // If msp_pairing_key_id is set, user_origin defaults to msp_provisioned
      // (that's what the dropdown is for). An explicit user_origin wins so an
      // admin can also mark customer_linked_to_msp — customer employees who
      // use the MSP's SSO but keep their account on cascade.
      const derivedUserOrigin: 'msp_provisioned' | 'customer_native' | 'customer_linked_to_msp' =
        data.user_origin
          ? data.user_origin
          : data.msp_pairing_key_id
          ? 'msp_provisioned'
          : 'customer_native'

      // The account is invited: it has no password until the person sets one
      // through a one-time link, so no admin ever knows it
      // (spec: admin-password-onboarding).
      const userResult = await client.query(`
        INSERT INTO accounts (organization_id, person_id, email, email_verified, status, created_by)
        VALUES ($1, $2, $3, true, 'invited', $4)
        RETURNING id, email, person_id AS contact_id, status, created_at
      `, [orgId, contactId, email, ctx.userId])
      const user = {
        ...userResult.rows[0],
        first_name: data.first_name.trim(),
        last_name: data.last_name.trim(),
        role_id: data.role_id || null,
        user_origin: derivedUserOrigin,
        msp_pairing_key_id: data.msp_pairing_key_id || null,
      }

      if (derivedUserOrigin !== 'customer_native' || data.msp_pairing_key_id) {
        await client.query(
          `INSERT INTO aegis_account_details (account_id, user_origin, msp_pairing_key_id)
           VALUES ($1, $2, $3)`,
          [user.id, derivedUserOrigin, data.msp_pairing_key_id || null],
        )
      }

      if (data.role_id) {
        await setAccountRoles(client, user.id, [data.role_id], ctx.userId)
      }

      await client.query('COMMIT')

      // Mint the invite set-password link (own row; origin from the request so
      // the URL is correct behind the proxy, not the baked NEXT_PUBLIC_APP_URL).
      const invite = await mintToken({
        userId: user.id,
        orgId,
        purpose: 'invite',
        createdBy: ctx.userId,
        baseUrl: publicBaseUrl(request),
      })

      return NextResponse.json(
        { user, setPasswordUrl: invite.url, expiresAt: invite.expiresAt },
        { status: 201 },
      )
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
  } catch (error: any) {
    // Core's grant rules, the MSP origin check and unknown or taken rows
    // answer with a fixed message (lib/role-grants.ts), never a 500.
    const refusal = accountWriteRefusal(error)
    if (refusal) return NextResponse.json({ error: refusal.message }, { status: refusal.status })
    console.error('Error creating user:', error)
    return NextResponse.json({ error: 'Failed to create user' }, { status: 500 })
  }
}
