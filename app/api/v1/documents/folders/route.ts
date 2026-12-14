import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, requireUser } from '@/lib/access'
import { folderAccess, folderAccessFilter } from '@/lib/folder-access'
import { auth } from '@/lib/auth'
import { query } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { z } from 'zod'
import { created, fail, pageOf, readListQuery } from '@/lib/api-reply'

const createSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().optional(),
  parentId: z.string().uuid().nullable().optional(),
  icon: z.string().max(50).optional(),
})

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()

  // A restricted folder is listed only for a role with a folder_permissions
  // grant (admins bypass) — the same predicate the document list applies, so
  // the two cannot disagree about what a caller may see.
  const access = folderAccess(ctx.perms, ctx.roleNames)
  const folder = folderAccessFilter(access, 2, { folderId: 'f.id' })

  try {
    const folders = await query(
      `SELECT f.id, f.name, f.description, f.parent_id, f.icon, f.display_order,
        COUNT(d.id)::int AS document_count
       FROM folders f
       LEFT JOIN documents d ON d.folder_id = f.id AND d.deleted_at IS NULL
       WHERE f.organization_id = $1 ${folder.clause}
       GROUP BY f.id, f.name, f.description, f.parent_id, f.icon, f.display_order
       ORDER BY f.display_order, f.name`,
      [orgId, ...folder.params]
    )

    return pageOf(folders, q)
  } catch (error) {
    console.error('Failed to fetch folders:', error)
    return fail(500, 'internal_error', 'Failed to fetch folders')
  }
}

export async function POST(request: NextRequest) {
  const guard = await requirePermission(request, 'documents:write')
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const body = await request.json()
  const parsed = createSchema.safeParse(body)

  if (!parsed.success) {
    return fail(400, 'invalid_request', 'Validation failed', parsed.error.flatten())
  }

  const d = parsed.data

  try {
    const result = await query(
      `INSERT INTO folders (organization_id, name, description, parent_id, icon)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, created_at`,
      [orgId, d.name, d.description || null, d.parentId || null, d.icon || null]
    )

    return created({ folder: result[0] })
  } catch (error) {
    console.error('Failed to create folder:', error)
    return fail(500, 'internal_error', 'Failed to create folder')
  }
}
