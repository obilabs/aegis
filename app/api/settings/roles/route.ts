import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { query, pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { RolePermissionsSchema, parseRolePermissions, roleShapeSql } from '@/lib/roles'
import { saveRolePermissions } from '@/lib/role-store'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const CreateRoleSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  permissions: RolePermissionsSchema,
})

/**
 * GET /api/settings/roles — list all roles with user counts
 */
export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const orgId = await getOrgId()

  const roles = await query<{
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
    WHERE r.organization_id = $1
    ORDER BY r.is_built_in DESC, r.name ASC`,
    [orgId]
  )

  return NextResponse.json({
    roles: roles.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      permissions: parseRolePermissions(r.permissions),
      isSystem: r.is_system,
      userCount: parseInt(r.user_count, 10),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  })
}

/**
 * POST /api/settings/roles — create a new custom role
 */
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const orgId = await getOrgId()

  // Check admin permission
  const userIsAdmin = await isAdmin(session.user.id)
  if (!userIsAdmin) {
    return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  }

  const body = await request.json()
  const parsed = CreateRoleSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
  }

  const { name, description, permissions } = parsed.data

  try {
    const client = await pool.connect()
    let r
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `INSERT INTO roles (organization_id, name, description, is_built_in, created_by)
         VALUES ($1, $2, $3, false, $4)
         RETURNING id, name, description, is_built_in AS is_system, created_at, updated_at`,
        [orgId, name, description || null, session.user.id]
      )
      r = result.rows[0]
      await saveRolePermissions(client, r.id, permissions)
      await client.query('COMMIT')
      r.permissions = permissions
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
    return NextResponse.json({
      role: {
        id: r.id,
        name: r.name,
        description: r.description,
        permissions: parseRolePermissions(r.permissions),
        isSystem: r.is_system,
        userCount: 0,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      },
    }, { status: 201 })
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      return NextResponse.json({ error: 'A role with that name already exists' }, { status: 409 })
    }
    throw err
  }
}
