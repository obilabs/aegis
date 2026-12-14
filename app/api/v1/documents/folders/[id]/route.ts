import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, requireStaff } from '@/lib/access'
import { folderAccess, folderAccessFilter } from '@/lib/folder-access'
import { auth } from '@/lib/auth'
import { query, queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { z } from 'zod'
import { ok, fail } from '@/lib/api-reply'

const updateSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  displayOrder: z.number().int().min(0).optional(),
})

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // Folder administration, like this route's PUT and DELETE: it reports the
  // restricted flag and the folder's access-control rows, which end users have
  // no use for. Staff only, and a restricted folder still needs a grant.
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id } = await params

  const access = folderAccess(ctx.perms, ctx.roleNames)
  // Same predicate, same $3, for both the folder itself and its children.
  const scope = folderAccessFilter(access, 3, { folderId: 'f.id' })

  try {
    const folder = await queryOne(
      `SELECT f.id, f.name, f.description, f.parent_id, f.icon, f.display_order,
        f.is_restricted, f.created_at, f.updated_at,
        COUNT(d.id)::int AS document_count
       FROM folders f
       LEFT JOIN documents d ON d.folder_id = f.id AND d.deleted_at IS NULL
       WHERE f.id = $1 AND f.organization_id = $2 ${scope.clause}
       GROUP BY f.id`,
      [id, orgId, ...scope.params]
    )

    if (!folder) {
      return fail(404, 'not_found', 'Folder not found')
    }

    // Get child folders (restricted children need a grant too)
    const children = await query(
      `SELECT f.id, f.name, f.icon FROM folders f
       WHERE f.parent_id = $1 AND f.organization_id = $2 ${scope.clause}
       ORDER BY f.display_order, f.name`,
      [id, orgId, ...scope.params]
    )

    // Get permissions if restricted
    let permissions: any[] = []
    if (folder.is_restricted) {
      permissions = await query(
        'SELECT id, role, permission FROM folder_permissions WHERE folder_id = $1 AND organization_id = $2',
        [id, orgId]
      )
    }

    return ok({ folder, children, permissions })
  } catch (error) {
    console.error('Failed to fetch folder:', error)
    return fail(500, 'internal_error', 'Failed to fetch folder')
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requirePermission(request, 'documents:write')
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id } = await params
  const body = await request.json()
  const parsed = updateSchema.safeParse(body)

  if (!parsed.success) {
    return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
  }

  const existing = await queryOne(
    'SELECT id FROM folders WHERE id = $1 AND organization_id = $2',
    [id, orgId]
  )
  if (!existing) {
    return fail(404, 'not_found', 'Folder not found')
  }

  const d = parsed.data

  // Prevent setting parent to self or descendant
  if (d.parentId !== undefined) {
    if (d.parentId === id) {
      return fail(400, 'invalid_request', 'A folder cannot be its own parent')
    }
    if (d.parentId) {
      // Check for circular reference
      let current = d.parentId
      while (current) {
        if (current === id) {
          return fail(400, 'invalid_request', 'Cannot move folder into its own descendant')
        }
        const parent = await queryOne(
          'SELECT parent_id FROM folders WHERE id = $1 AND organization_id = $2',
          [current, orgId]
        )
        current = parent?.parent_id || null
      }
    }
  }

  const sets: string[] = []
  const vals: any[] = []
  let idx = 1

  if (d.name !== undefined) { sets.push(`name = $${idx++}`); vals.push(d.name) }
  if (d.description !== undefined) { sets.push(`description = $${idx++}`); vals.push(d.description) }
  if (d.parentId !== undefined) { sets.push(`parent_id = $${idx++}`); vals.push(d.parentId) }
  if (d.icon !== undefined) { sets.push(`icon = $${idx++}`); vals.push(d.icon) }
  if (d.displayOrder !== undefined) { sets.push(`display_order = $${idx++}`); vals.push(d.displayOrder) }

  if (sets.length === 0) {
    return fail(400, 'invalid_request', 'No fields to update')
  }

  sets.push('updated_at = NOW()')
  vals.push(id, orgId)

  try {
    await query(
      `UPDATE folders SET ${sets.join(', ')} WHERE id = $${idx++} AND organization_id = $${idx++}`,
      vals
    )
    return ok({ message: 'Folder updated' })
  } catch (error) {
    console.error('Failed to update folder:', error)
    return fail(500, 'internal_error', 'Failed to update folder')
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requirePermission(request, 'documents:delete')
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id } = await params

  const folder = await queryOne(
    'SELECT id, parent_id FROM folders WHERE id = $1 AND organization_id = $2',
    [id, orgId]
  )
  if (!folder) {
    return fail(404, 'not_found', 'Folder not found')
  }

  try {
    // Move documents in this folder to the parent folder (or unassign)
    await query(
      'UPDATE documents SET folder_id = $1 WHERE folder_id = $2 AND organization_id = $3',
      [folder.parent_id || null, id, orgId]
    )

    // Move child folders to the parent folder (or make them root)
    await query(
      'UPDATE folders SET parent_id = $1 WHERE parent_id = $2 AND organization_id = $3',
      [folder.parent_id || null, id, orgId]
    )

    // Delete the folder
    await query(
      'DELETE FROM folders WHERE id = $1 AND organization_id = $2',
      [id, orgId]
    )

    return new NextResponse(null, { status: 204 })
  } catch (error) {
    console.error('Failed to delete folder:', error)
    return fail(500, 'internal_error', 'Failed to delete folder')
  }
}
