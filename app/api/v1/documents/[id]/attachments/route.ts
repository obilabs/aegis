import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, requireUser } from '@/lib/access'
import { folderAccess, folderAccessFilter } from '@/lib/folder-access'
import { auth } from '@/lib/auth'
import { query, queryOne } from '@/lib/db'
import { getOrgId, getUserId } from '@/lib/org'
import { uploadFile, buildDocumentKey, validateUpload } from '@/lib/storage'
import { created, fail, pageOf, readListQuery } from '@/lib/api-reply'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const ctx = await requireUser(request)
  if (ctx instanceof NextResponse) return ctx
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id } = await params

  // Verify the document exists, belongs to the org, and is in a folder the
  // caller may read (the shared predicate in lib/folder-access, as used by the
  // document read and the attachment download). Inaccessible → 404.
  const access = folderAccess(ctx.perms, ctx.roleNames)
  const folder = folderAccessFilter(access, 3, { folderId: 'd.folder_id', nullable: true })
  const doc = await queryOne(
    `SELECT d.id FROM documents d
     LEFT JOIN folders f ON d.folder_id = f.id
     WHERE d.id = $1 AND d.organization_id = $2 AND d.deleted_at IS NULL ${folder.clause}`,
    [id, orgId, ...folder.params]
  )
  if (!doc) {
    return fail(404, 'not_found', 'Document not found')
  }

  try {
    const attachments = await query(
      `SELECT da.id, da.file_name, da.file_type, da.file_size, da.created_at,
        COALESCE(u.name, u.email) AS uploaded_by_name
       FROM document_attachments da
       LEFT JOIN accounts u ON da.uploaded_by = u.id
       WHERE da.document_id = $1 AND da.organization_id = $2
       ORDER BY da.created_at DESC`,
      [id, orgId]
    )
    return pageOf(attachments, q)
  } catch (error) {
    console.error('Failed to fetch attachments:', error)
    return fail(500, 'internal_error', 'Failed to fetch attachments')
  }
}

export async function POST(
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

  // Verify document exists and belongs to org
  const doc = await queryOne(
    'SELECT id FROM documents WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL',
    [id, orgId]
  )
  if (!doc) {
    return fail(404, 'not_found', 'Document not found')
  }

  try {
    const formData = await request.formData()
    const file = formData.get('file') as File | null

    if (!file) {
      return fail(400, 'invalid_request', 'No file provided')
    }

    const validation = validateUpload(file.size, file.type)
    if (!validation.valid) {
      return fail(400, 'invalid_request', validation.error ?? 'The file cannot be uploaded.')
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const storageKey = buildDocumentKey(orgId, id, file.name)

    await uploadFile(storageKey, buffer, file.type)

    const userId = await getUserId(session.user.email)
    const result = await query(
      `INSERT INTO document_attachments (organization_id, document_id, file_name, file_type, file_size, storage_key, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, file_name, file_type, file_size, created_at`,
      [orgId, id, file.name, file.type, file.size, storageKey, userId]
    )

    return created({ attachment: result[0] })
  } catch (error) {
    console.error('Failed to upload attachment:', error)
    return fail(500, 'internal_error', 'Failed to upload file')
  }
}
