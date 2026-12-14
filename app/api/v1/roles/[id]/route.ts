import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { requireAdmin } from '@/lib/require-admin'
import { loadRolePermissions, loadRoleReply, saveRolePermissions } from '@/lib/role-store'
import { notAegisPermissions } from '@/lib/roles'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { badRequest, conflict, noContent, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'

type Params = { params: Promise<{ id: string }> }

/** GET /api/v1/roles/{id}: core roles.get. Staff, as the list. */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  try {
    const role = await loadRoleReply(pool, id, ctx.orgId)
    if (!role) return notFound('Role not found')
    return ok(role)
  } catch (error) {
    console.error('Error fetching role:', error)
    return serverError('Failed to fetch role', error)
  }
}

/**
 * PATCH /api/v1/roles/{id}: core roles.update. Administrators only.
 *
 * Built-in roles (core's owner, admin, technician, reader, member): their
 * permissions and ticket access are set by Aegis (lib/roles.ts) and cannot be
 * changed, nor their name; only the description can. Custom roles: anything.
 */
export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const body = await readCoreBody(request, 'roles.update')
  if (body instanceof NextResponse) return body
  const { id } = await params

  if (body.permissions !== undefined) {
    const unknown = notAegisPermissions(body.permissions)
    if (unknown.length) return badRequest('These permissions are not Aegis permissions.', unknown)
  }
  if (body.name !== undefined && !body.name.trim()) return badRequest('Name cannot be empty')
  if (Object.keys(body).length === 0) return badRequest('No updates provided')

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const existing = await client.query(
      'SELECT is_built_in FROM roles WHERE id = $1 AND organization_id = $2 FOR UPDATE',
      [id, admin.orgId],
    )
    if (existing.rows.length === 0) {
      await client.query('ROLLBACK')
      return notFound('Role not found')
    }
    if (existing.rows[0].is_built_in) {
      if (body.name !== undefined) {
        await client.query('ROLLBACK')
        return badRequest('Built-in roles cannot be renamed')
      }
      if (body.permissions !== undefined || body.ticket_access !== undefined) {
        await client.query('ROLLBACK')
        return badRequest('The permissions of a built-in role are set by Aegis. Create a custom role to change them.')
      }
    }

    const before = await loadRolePermissions(client, id)
    const sets: string[] = ['updated_at = now()']
    const values: unknown[] = [id, admin.orgId]
    if (body.name !== undefined) {
      values.push(body.name.trim())
      sets.push(`name = $${values.length}`)
    }
    if (body.description !== undefined) {
      values.push(body.description?.trim() || null)
      sets.push(`description = $${values.length}`)
    }
    await client.query(`UPDATE roles SET ${sets.join(', ')} WHERE id = $1 AND organization_id = $2`, values)
    await saveRolePermissions(client, id, { permissions: body.permissions, ticket_access: body.ticket_access })
    const role = await loadRoleReply(client, id, admin.orgId)
    await client.query('COMMIT')

    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'role.update', actionCategory: 'settings',
      entityType: 'roles', entityId: id, entityName: role.name,
      oldValues: before as unknown as Record<string, unknown>,
      newValues: body as Record<string, unknown>,
      actorIp: getClientIp(request.headers),
    })
    return ok(role)
  } catch (err: unknown) {
    await client.query('ROLLBACK').catch(() => {})
    if ((err as { code?: string })?.code === '23505') return conflict('A role with that name already exists')
    console.error('Error updating role:', err)
    return serverError('Failed to update role', err)
  } finally {
    client.release()
  }
}

/**
 * DELETE /api/v1/roles/{id}: core roles.delete (204). A custom role that no
 * account holds; built-in roles cannot be deleted. Administrators only.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const { id } = await params
  try {
    const role = await loadRoleReply(pool, id, admin.orgId)
    if (!role) return notFound('Role not found')
    if (role.is_built_in) return badRequest('Built-in roles cannot be deleted')
    if (role.account_count > 0) {
      return conflict(`Cannot delete role "${role.name}" — ${role.account_count} user(s) still have this role. Reassign them first.`)
    }
    await pool.query('DELETE FROM roles WHERE id = $1 AND organization_id = $2 AND NOT is_built_in', [id, admin.orgId])
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'role.delete', actionCategory: 'delete',
      entityType: 'roles', entityId: id, entityName: role.name,
      actorIp: getClientIp(request.headers),
    })
    return noContent()
  } catch (error) {
    console.error('Error deleting role:', error)
    return serverError('Failed to delete role', error)
  }
}
