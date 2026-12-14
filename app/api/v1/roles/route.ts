import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { query, pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { RolePermissionsSchema, parseRolePermissions, roleShapeSql } from '@/lib/roles'
import { saveRolePermissions } from '@/lib/role-store'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { created, fail, ok, pageOf, readListQuery } from '@/lib/api-reply'

const CreateRoleSchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().max(500).optional(),
  permissions: RolePermissionsSchema,
})

/**
 * GET /api/v1/roles — list all roles with user counts
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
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
    account_count: string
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
        WHERE ar.role_id = r.id AND ac.status <> 'deleted')::text AS account_count
    FROM roles r
    WHERE r.organization_id = $1
    ORDER BY r.is_built_in DESC, r.name ASC`,
    [orgId]
  )

  return pageOf(roles.map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    permissions: parseRolePermissions(r.permissions),
    isSystem: r.is_system,
    accountCount: parseInt(r.account_count, 10),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  })), q)
}

/**
 * POST /api/v1/roles — create a new custom role
 */
export async function POST(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()

  // Check admin permission
  const userIsAdmin = await isAdmin(session.user.id)
  if (!userIsAdmin) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  const body = await request.json()
  const parsed = CreateRoleSchema.safeParse(body)
  if (!parsed.success) {
    return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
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
    return created({
      role: {
        id: r.id,
        name: r.name,
        description: r.description,
        permissions: parseRolePermissions(r.permissions),
        isSystem: r.is_system,
        accountCount: 0,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      },
    })
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === '23505') {
      return fail(409, 'conflict', 'A role with that name already exists')
    }
    throw err
  }
}
