import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { query, queryOne, pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { RolePermissionsSchema, parseRolePermissions, roleShapeSql } from '@/lib/roles'
import { loadRolePermissions, saveRolePermissions } from '@/lib/role-store'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const UpdateRoleSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(500).optional(),
  permissions: RolePermissionsSchema.optional(),
})

async function requireAdmin(request: NextRequest): Promise<{ userId: string; orgId: string } | NextResponse> {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const orgId = await getOrgId()
  const userIsAdmin = await isAdmin(session.user.id)
  if (!userIsAdmin) {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }
  return { userId: session.user.id, orgId }
}

/**
 * GET /api/settings/roles/[id] — get a single role with user count
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { id } = await params
  const orgId = await getOrgId()

  const role = await queryOne<{
    id: string
    name: string
    description: string | null
    permissions: Record<string, unknown>
    is_system: boolean
    created_at: Date
    updated_at: Date
    user_count: string
  }>(
    `SELECT
      r.id,
      r.name,
      r.description,
      ${roleShapeSql('r')} AS permissions,
      r.is_built_in AS is_system,
      r.created_at,
      r.updated_at,
      (SELECT COUNT(*) FROM account_roles ar JOIN accounts ac ON ac.id = ar.account_id
        WHERE ar.role_id = r.id AND ac.status <> 'deleted')::text AS user_count
    FROM roles r
    WHERE r.id = $1 AND r.organization_id = $2`,
    [id, orgId]
  )

  if (!role) {
    return NextResponse.json({ error: 'Role not found' }, { status: 404 })
  }

  return NextResponse.json({
    role: {
      id: role.id,
      name: role.name,
      description: role.description,
      permissions: parseRolePermissions(role.permissions),
      isSystem: role.is_system,
      userCount: parseInt(role.user_count, 10),
      createdAt: role.created_at,
      updatedAt: role.updated_at,
    },
  })
}

/**
 * PATCH /api/settings/roles/[id] — update a role's permissions
 *
 * Built-in roles (core's owner, admin, technician, reader, member): their permissions and ticket access are set by
 * Aegis (lib/roles.ts) and cannot be changed; only the description can.
 * Custom roles: can change everything.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminCheck = await requireAdmin(request)
  if (adminCheck instanceof NextResponse) return adminCheck

  const { orgId } = adminCheck
  const { id } = await params

  const body = await request.json()
  const parsed = UpdateRoleSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
  }

  const existing = await queryOne<{
    id: string
    is_system: boolean
  }>(
    'SELECT id, is_built_in AS is_system FROM roles WHERE id = $1 AND organization_id = $2',
    [id, orgId]
  )

  if (!existing) {
    return NextResponse.json({ error: 'Role not found' }, { status: 404 })
  }

  const updates: string[] = []
  const values: unknown[] = []
  let paramIndex = 1

  if (parsed.data.name !== undefined) {
    if (existing.is_system) {
      return NextResponse.json({ error: 'Built-in roles cannot be renamed' }, { status: 400 })
    }
    updates.push(`name = $${paramIndex++}`)
    values.push(parsed.data.name)
  }

  if (parsed.data.description !== undefined) {
    updates.push(`description = $${paramIndex++}`)
    values.push(parsed.data.description)
  }

  if (parsed.data.permissions !== undefined) {
    if (existing.is_system) {
      return NextResponse.json(
        { error: 'The permissions of a built-in role are set by Aegis. Create a custom role to change them.' },
        { status: 400 },
      )
    }
  }

  if (updates.length === 0 && parsed.data.permissions === undefined) {
    return NextResponse.json({ error: 'No updates provided' }, { status: 400 })
  }

  values.push(id, orgId)

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const before = await loadRolePermissions(client, id)
    const result = await client.query(
      `UPDATE roles SET ${updates.length ? updates.join(', ') : 'name = name'}
       WHERE id = $${paramIndex++} AND organization_id = $${paramIndex}
       RETURNING id, name, description, is_built_in AS is_system, created_at, updated_at`,
      values
    )
    if (result.rows.length === 0) {
      await client.query('ROLLBACK')
      return NextResponse.json({ error: 'Role not found' }, { status: 404 })
    }
    if (parsed.data.permissions !== undefined) {
      await saveRolePermissions(client, id, parsed.data.permissions)
    }
    const after = await loadRolePermissions(client, id)
    await client.query('COMMIT')

    const r = { ...result.rows[0], permissions: after }
    logAudit({
      orgId, userId: adminCheck.userId, action: 'role.update', actionCategory: 'settings',
      entityType: 'roles', entityId: id, entityName: r.name,
      oldValues: before as unknown as Record<string, unknown>,
      newValues: parsed.data as Record<string, unknown>,
      actorIp: getClientIp(request.headers),
    })

    return NextResponse.json({
      role: {
        id: r.id,
        name: r.name,
        description: r.description,
        permissions: parseRolePermissions(r.permissions),
        isSystem: r.is_system,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      },
    })
  } catch (err: unknown) {
    await client.query('ROLLBACK').catch(() => {})
    if ((err as { code?: string })?.code === '23505') {
      return NextResponse.json({ error: 'A role with that name already exists' }, { status: 409 })
    }
    throw err
  } finally {
    client.release()
  }
}

/**
 * DELETE /api/settings/roles/[id] — delete a custom role
 *
 * System roles cannot be deleted.
 * Users with this role must be reassigned first (returns error if any users have this role).
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const adminCheck = await requireAdmin(request)
  if (adminCheck instanceof NextResponse) return adminCheck

  const { orgId } = adminCheck
  const { id } = await params

  const existing = await queryOne<{
    id: string
    is_system: boolean
    name: string
  }>(
    'SELECT id, is_built_in AS is_system, name FROM roles WHERE id = $1 AND organization_id = $2',
    [id, orgId]
  )

  if (!existing) {
    return NextResponse.json({ error: 'Role not found' }, { status: 404 })
  }

  if (existing.is_system) {
    return NextResponse.json({ error: 'Built-in roles cannot be deleted' }, { status: 400 })
  }

  // Check if any users have this role
  const userCount = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text as count FROM account_roles ar JOIN accounts ac ON ac.id = ar.account_id
      WHERE ar.role_id = $1 AND ac.organization_id = $2 AND ac.status <> 'deleted'`,
    [id, orgId]
  )

  if (userCount && parseInt(userCount.count, 10) > 0) {
    return NextResponse.json({
      error: `Cannot delete role "${existing.name}" — ${userCount.count} user(s) still have this role. Reassign them first.`,
    }, { status: 409 })
  }

  await pool.query(
    'DELETE FROM roles WHERE id = $1 AND organization_id = $2 AND NOT is_built_in',
    [id, orgId]
  )

  logAudit({
    orgId, userId: adminCheck.userId, action: 'role.delete', actionCategory: 'delete',
    entityType: 'roles', entityId: id, entityName: existing.name,
    actorIp: getClientIp(request.headers),
  })

  return NextResponse.json({ success: true })
}
