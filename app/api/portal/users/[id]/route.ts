import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { hasPermission, isAdmin } from '@/lib/permissions'
import { accountCanGrantRoles, decideLastAdmin, decidePrivilegedUpdate, lookupRole, userHasAdminRole } from '@/lib/role-grants'
import { logAudit, getClientIp } from '@/lib/audit'
import { releaseSeatsAtOffboarding, releasedSeatsMessage, type HeldSeat } from '@/lib/services'
import { setAccountRoles } from '@/lib/role-store'
import { accountIsAdminSql } from '@/lib/roles'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const updateUserSchema = z.object({
  first_name: z.string().min(1).max(100).optional(),
  last_name: z.string().min(1).max(100).optional(),
  role_id: z.string().uuid().optional().nullable(),
  status: z.enum(['active', 'inactive', 'suspended']).optional(),
  contact_id: z.string().uuid().optional().nullable(),
  ui_mode: z.string().max(20).optional().nullable(),
  show_tooltips: z.boolean().optional(),
  compact_view: z.boolean().optional(),
  keyboard_shortcuts_enabled: z.boolean().optional(),
  dashboard_view_preference: z.string().max(20).optional().nullable(),
})

const PREFERENCE_FIELDS = [
  'ui_mode',
  'show_tooltips',
  'compact_view',
  'keyboard_shortcuts_enabled',
  'dashboard_view_preference',
] as const

/** The account as the users screens read it (field names unchanged). */
const ACCOUNT_SELECT = `
  SELECT
    ac.id,
    ac.email,
    p.first_name,
    p.last_name,
    (SELECT ar.role_id FROM account_roles ar JOIN roles r ON r.id = ar.role_id
      WHERE ar.account_id = ac.id ORDER BY r.is_built_in DESC, r.name LIMIT 1) AS role_id,
    (SELECT string_agg(r.name, ', ' ORDER BY r.name) FROM account_roles ar JOIN roles r ON r.id = ar.role_id
      WHERE ar.account_id = ac.id) AS role_name,
    ac.status,
    ac.person_id AS contact_id,
    pref.ui_mode,
    COALESCE(pref.show_tooltips, true) AS show_tooltips,
    COALESCE(pref.compact_view, false) AS compact_view,
    COALESCE(pref.keyboard_shortcuts_enabled, true) AS keyboard_shortcuts_enabled,
    pref.dashboard_view_preference,
    ac.last_sign_in_at AS last_login_at,
    ac.created_at,
    ac.updated_at,
    p.first_name AS contact_first_name,
    p.last_name AS contact_last_name,
    p.preferred_name,
    p.pronouns,
    CASE WHEN p.person_type = 'staff' THEN 'employee'
         WHEN co.company_type IN ('vendor', 'partner') THEN co.company_type
         ELSE 'customer' END AS contact_type,
    p.email AS contact_email,
    p.work_phone AS contact_phone,
    p.mobile_phone AS contact_mobile,
    p.department_id,
    d.name AS department_name,
    p.job_title_id,
    jt.name AS job_title_name,
    p.location_id,
    l.name AS location_name,
    p.company_id,
    co.name AS company_name
  FROM accounts ac
  JOIN people p ON p.id = ac.person_id
  LEFT JOIN aegis_account_preferences pref ON pref.account_id = ac.id
  LEFT JOIN departments d ON p.department_id = d.id
  LEFT JOIN job_titles jt ON p.job_title_id = jt.id
  LEFT JOIN locations l ON p.location_id = l.id
  LEFT JOIN companies co ON p.company_id = co.id
`

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params

    // A user may read their OWN record; reading anyone else's requires
    // accounts:read.
    const ctx = await getAuthContext(request)
    if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (id !== ctx.userId && !(await hasPermission(ctx.userId, 'accounts:read'))) {
      return NextResponse.json({ error: 'Requires the accounts:read permission' }, { status: 403 })
    }

    const result = await pool.query(
      `${ACCOUNT_SELECT} WHERE ac.id = $1 AND ac.organization_id = $2`,
      [id, ctx.orgId],
    )

    if (result.rows.length === 0) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    return NextResponse.json(result.rows[0])
  } catch (error) {
    console.error('Error fetching user:', error)
    return NextResponse.json({ error: 'Failed to fetch user' }, { status: 500 })
  }
}

/** The database refused a role grant (core's grant rules). */
function grantRefusal(err: unknown): string | null {
  const e = err as { code?: string; message?: string }
  if (e?.code === 'P0001' && typeof e.message === 'string') return e.message
  // Core's account_roles rules (only an owner or admin grants; only an owner
  // grants owner) refuse with insufficient_privilege.
  if (e?.code === '42501' && typeof e.message === 'string') return e.message
  if (e?.code === '23514' && /account_roles_not_self_granted/.test(String((err as { constraint?: string }).constraint))) {
    return 'You cannot change your own role.'
  }
  return null
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await getAuthContext(request)
    if (!ctx) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { userId, orgId } = ctx

    const { id } = await params
    const body = await request.json()
    const parsed = updateUserSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const data = parsed.data

    // role_id / status / contact_id are PRIVILEGED fields: changing them, or
    // editing ANOTHER account at all, requires accounts:write (or admin). A
    // user may still change their OWN preferences and name.
    const touchesPrivileged =
      data.role_id !== undefined ||
      data.status !== undefined ||
      data.contact_id !== undefined
    if (touchesPrivileged || id !== userId) {
      if (!(await hasPermission(userId, 'accounts:write'))) {
        return NextResponse.json(
          { error: 'Requires the accounts:write permission' },
          { status: 403 },
        )
      }
    }

    // Role-grant policy (Principle 1, lib/role-grants.ts): admin roles are only
    // granted by an admin, admins are only changed by an admin, and nobody
    // changes their own role. Core's account_roles rules back it up.
    let newRoleIsAdmin = false
    let targetIsAdmin = false
    let actorIsAdmin = false
    if (touchesPrivileged) {
      if (data.role_id) {
        const role = await lookupRole(data.role_id, orgId)
        if (!role) {
          return NextResponse.json({ error: 'Role not found' }, { status: 400 })
        }
        newRoleIsAdmin = role.adminAccess
      }
      targetIsAdmin = await userHasAdminRole(id, orgId)
      actorIsAdmin = await isAdmin(userId)
      const decision = decidePrivilegedUpdate({
        actorUserId: userId,
        actorIsAdmin,
        actorCanGrant: data.role_id !== undefined ? await accountCanGrantRoles(userId) : false,
        targetUserId: id,
        changesRole: data.role_id !== undefined,
        newRoleIsAdmin,
        targetIsAdmin,
        touchesPrivileged,
      })
      if (!decision.ok) {
        return NextResponse.json({ error: decision.error }, { status: decision.status })
      }
    }

    const hasNameChange = data.first_name !== undefined || data.last_name !== undefined
    const prefChanges = PREFERENCE_FIELDS.filter(k => data[k] !== undefined)
    if (!touchesPrivileged && !hasNameChange && prefChanges.length === 0) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
    }

    // Last-admin guard — the decision lives in lib/role-grants.ts.
    const willDeactivate = data.status !== undefined && data.status !== 'active'
    const willChangeRole = data.role_id !== undefined
    if (willDeactivate || willChangeRole) {
      const targetRes = await pool.query(
        `SELECT ${accountIsAdminSql('ac.id')} AS is_admin, ac.status
           FROM accounts ac
          WHERE ac.id = $1 AND ac.organization_id = $2`,
        [id, orgId],
      )
      const target = targetRes.rows[0]
      const decision = await decideLastAdmin(
        {
          targetIsActiveAdmin: target?.is_admin === true && target?.status === 'active',
          willDeactivate,
          willChangeRole,
          newRoleIsAdmin: willChangeRole ? newRoleIsAdmin : target?.is_admin === true,
        },
        async () => {
          const countRes = await pool.query(
            `SELECT COUNT(*)::int AS n
               FROM accounts ac
              WHERE ac.organization_id = $1 AND ac.status = 'active'
                AND ${accountIsAdminSql('ac.id')}`,
            [orgId],
          )
          return countRes.rows[0]?.n ?? 0
        },
      )
      if (!decision.ok) {
        return NextResponse.json({ error: decision.error }, { status: decision.status })
      }
    }

    // The PRIOR privileged state, for the audit trail.
    const prev = await pool.query(
      `SELECT ac.status, ac.person_id AS contact_id,
              (SELECT ar.role_id FROM account_roles ar WHERE ar.account_id = ac.id
                ORDER BY ar.granted_at LIMIT 1) AS role_id
         FROM accounts ac WHERE ac.id = $1 AND ac.organization_id = $2`,
      [id, orgId],
    )
    const priorPrivileged: { role_id: string | null; status: string; contact_id: string | null } | null =
      prev.rows[0] ?? null
    if (!priorPrivileged) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 })
    }

    // Suspending an account gives back the seats its person holds, in the
    // same transaction as the status change (lib/services.ts).
    const actorIp = getClientIp(request.headers)
    let released: HeldSeat[] = []
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      if (data.contact_id !== undefined && data.contact_id !== null) {
        await client.query(`UPDATE accounts SET person_id = $1 WHERE id = $2 AND organization_id = $3`, [
          data.contact_id, id, orgId,
        ])
      }
      if (data.status !== undefined) {
        if (data.status === 'active') {
          await client.query(
            `UPDATE accounts SET status = 'active', suspended_at = NULL, suspended_by = NULL,
                    suspended_reason = NULL, suspended_until = NULL, is_archived = false
              WHERE id = $1 AND organization_id = $2 AND status IN ('active', 'suspended', 'locked')`,
            [id, orgId],
          )
        } else {
          await client.query(
            `UPDATE accounts SET status = 'suspended', suspended_at = now(), suspended_by = $3,
                    suspended_reason = $4
              WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`,
            [id, orgId, userId, data.status === 'inactive' ? 'Deactivated by an administrator' : 'Suspended by an administrator'],
          )
          // No session outlives a suspension.
          await client.query(`DELETE FROM auth_sessions WHERE account_id = $1`, [id])
        }
      }
      if (data.role_id !== undefined) {
        await setAccountRoles(client, id, data.role_id ? [data.role_id] : [], userId)
      }
      if (hasNameChange) {
        await client.query(
          `UPDATE people p SET first_name = COALESCE($1, p.first_name), last_name = COALESCE($2, p.last_name)
             FROM accounts ac WHERE ac.id = $3 AND ac.organization_id = $4 AND p.id = ac.person_id`,
          [data.first_name?.trim() ?? null, data.last_name?.trim() ?? null, id, orgId],
        )
      }
      if (prefChanges.length > 0) {
        const cols = prefChanges.join(', ')
        const vals = prefChanges.map((_, i) => `$${i + 2}`).join(', ')
        const sets = prefChanges.map(k => `${k} = EXCLUDED.${k}`).join(', ')
        await client.query(
          `INSERT INTO aegis_account_preferences (account_id, ${cols}) VALUES ($1, ${vals})
           ON CONFLICT (account_id) DO UPDATE SET ${sets}, updated_at = now()`,
          [id, ...prefChanges.map(k => data[k] ?? null)],
        )
      }
      if (willDeactivate) {
        const person = await client.query(`SELECT person_id FROM accounts WHERE id = $1`, [id])
        released = await releaseSeatsAtOffboarding(client, {
          orgId, contactIds: [person.rows[0].person_id], actor: { userId, ip: actorIp },
        })
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      const refusal = grantRefusal(error)
      if (refusal) return NextResponse.json({ error: refusal }, { status: 403 })
      throw error
    } finally {
      client.release()
    }

    const result = await pool.query(
      `SELECT ac.id, ac.email, p.first_name, p.last_name,
              (SELECT ar.role_id FROM account_roles ar WHERE ar.account_id = ac.id
                ORDER BY ar.granted_at LIMIT 1) AS role_id,
              ac.status, ac.person_id AS contact_id, ac.updated_at
         FROM accounts ac JOIN people p ON p.id = ac.person_id
        WHERE ac.id = $1`,
      [id],
    )
    const updated = result.rows[0]

    // Audit privileged changes (role/status/person); preference and name
    // edits are not.
    if (touchesPrivileged) {
      const oldValues: Record<string, unknown> = {}
      const newValues: Record<string, unknown> = {}
      if (data.role_id !== undefined) { oldValues.role_id = priorPrivileged.role_id; newValues.role_id = data.role_id ?? null }
      if (data.status !== undefined) { oldValues.status = priorPrivileged.status; newValues.status = updated.status }
      if (data.contact_id !== undefined) { oldValues.contact_id = priorPrivileged.contact_id; newValues.contact_id = data.contact_id ?? null }
      logAudit({
        orgId,
        userId, // the actor performing the change
        action: 'account.privileged_update',
        actionCategory: 'update',
        entityType: 'user',
        entityId: id,
        entityName: updated.email,
        oldValues,
        newValues,
        actorIp,
      })

      // A grant or removal of administrator access gets its own, explicitly
      // named audit entry so it is easy to find in the trail.
      if (data.role_id !== undefined && newRoleIsAdmin !== targetIsAdmin) {
        logAudit({
          orgId,
          userId,
          action: newRoleIsAdmin ? 'account.admin_role.grant' : 'account.admin_role.revoke',
          actionCategory: 'update',
          entityType: 'user',
          entityId: id,
          entityName: updated.email,
          oldValues: { role_id: priorPrivileged.role_id, is_admin: targetIsAdmin },
          newValues: { role_id: data.role_id ?? null, is_admin: newRoleIsAdmin },
          actorIp,
        })
      }
    }

    return NextResponse.json({
      ...updated,
      released_seats: released,
      released_message: releasedSeatsMessage(released),
    })
  } catch (error) {
    console.error('Error updating user:', error)
    return NextResponse.json({ error: 'Failed to update user' }, { status: 500 })
  }
}
