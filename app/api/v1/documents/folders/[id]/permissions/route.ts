import { NextRequest, NextResponse } from 'next/server'
import { requireStaff } from '@/lib/access'
import { auth } from '@/lib/auth'
import { query, queryOne } from '@/lib/db'
import { getOrgId, getAuthContext } from '@/lib/org'
import { hasPermission } from '@/lib/permissions'
import { z } from 'zod'
import { ok, fail } from '@/lib/api-reply'

const permissionsSchema = z.object({
  isRestricted: z.boolean(),
  permissions: z.array(z.object({
    role: z.string().min(1).max(50),
    permission: z.enum(['read', 'write', 'manage']),
  })),
})

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id } = await params

  const folder = await queryOne(
    'SELECT id, is_restricted FROM folders WHERE id = $1 AND organization_id = $2',
    [id, orgId]
  )
  if (!folder) {
    return fail(404, 'not_found', 'Folder not found')
  }

  try {
    const permissions = await query(
      'SELECT id, role, permission FROM folder_permissions WHERE folder_id = $1 AND organization_id = $2',
      [id, orgId]
    )
    return ok({ isRestricted: folder.is_restricted, permissions })
  } catch (error) {
    console.error('Failed to fetch folder permissions:', error)
    return fail(500, 'internal_error', 'Failed to fetch permissions')
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id } = await params

  // Authorization (audit 2026-07-23): setting folder permissions is a settings action.
  const ctx = await getAuthContext(request)
  if (!ctx || !(await hasPermission(ctx.userId, 'documents:write'))) {
    return fail(403, 'forbidden', 'Requires the documents:write permission')
  }

  const body = await request.json()
  const parsed = permissionsSchema.safeParse(body)

  if (!parsed.success) {
    return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
  }

  const folder = await queryOne(
    'SELECT id FROM folders WHERE id = $1 AND organization_id = $2',
    [id, orgId]
  )
  if (!folder) {
    return fail(404, 'not_found', 'Folder not found')
  }

  const { isRestricted, permissions } = parsed.data

  try {
    // Update folder restriction flag
    await query(
      'UPDATE folders SET is_restricted = $1, updated_at = NOW() WHERE id = $2 AND organization_id = $3',
      [isRestricted, id, orgId]
    )

    // Replace all permissions
    await query('DELETE FROM folder_permissions WHERE folder_id = $1 AND organization_id = $2', [id, orgId])

    if (isRestricted && permissions.length > 0) {
      for (const p of permissions) {
        await query(
          'INSERT INTO folder_permissions (organization_id, folder_id, role, permission) VALUES ($1, $2, $3, $4)',
          [orgId, id, p.role, p.permission]
        )
      }
    }

    return ok({ message: 'Permissions updated' })
  } catch (error) {
    console.error('Failed to update folder permissions:', error)
    return fail(500, 'internal_error', 'Failed to update permissions')
  }
}
