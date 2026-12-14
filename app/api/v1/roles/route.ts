import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { loadRoleReply, roleReplyColumns, saveRolePermissions } from '@/lib/role-store'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { badRequest, conflict, created, listReply, readCoreBody, readListQuery, serverError } from '@/lib/api-reply'
import { notAegisPermissions } from '@/lib/roles'

/**
 * GET /api/v1/roles: core roles.list. Every role of the organization with
 * its permissions, ticket access (NULL reads as 'own') and account_count,
 * except core's recovery role. Staff.
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const roles = await pool.query(
      `SELECT ${roleReplyColumns('r')}
         FROM roles r
        WHERE r.organization_id = $1
          -- The emergency account's role is set up on Settings > Emergency
          -- access, never picked (lib/recovery.ts).
          AND NOT (r.is_built_in AND r.name = 'recovery')
        ORDER BY r.is_built_in DESC, r.name ASC
        LIMIT $2 OFFSET $3`,
      [ctx.orgId, q.limit + 1, q.offset],
    )
    return listReply(roles.rows, q)
  } catch (error) {
    console.error('Error listing roles:', error)
    return serverError('Failed to list roles', error)
  }
}

/**
 * POST /api/v1/roles: core roles.create, a custom role. Administrators only.
 * Permissions are Aegis's names; ticket access left out is 'own'.
 */
export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const body = await readCoreBody(request, 'roles.create')
  if (body instanceof NextResponse) return body
  const unknown = notAegisPermissions(body.permissions)
  if (unknown.length) return badRequest('These permissions are not Aegis permissions.', unknown)
  if (!body.name.trim()) return badRequest('Name cannot be empty')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const ins = await client.query(
      `INSERT INTO roles (organization_id, name, description, is_built_in, created_by)
       VALUES ($1, $2, $3, false, $4) RETURNING id`,
      [admin.orgId, body.name.trim(), body.description?.trim() || null, admin.userId],
    )
    const id = ins.rows[0].id as string
    await saveRolePermissions(client, id, {
      permissions: body.permissions,
      ticket_access: body.ticket_access === undefined ? 'own' : body.ticket_access,
    })
    const role = await loadRoleReply(client, id, admin.orgId)
    await client.query('COMMIT')
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'role.create', actionCategory: 'create',
      entityType: 'roles', entityId: id, entityName: role.name,
      newValues: { permissions: role.permissions, ticket_access: role.ticket_access },
      actorIp: getClientIp(request.headers),
    })
    return created(role)
  } catch (err: unknown) {
    await client.query('ROLLBACK').catch(() => {})
    if ((err as { code?: string })?.code === '23505') return conflict('A role with that name already exists')
    console.error('Error creating role:', err)
    return serverError('Failed to create role', err)
  } finally {
    client.release()
  }
}
