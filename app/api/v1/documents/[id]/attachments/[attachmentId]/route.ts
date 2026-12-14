import { NextRequest, NextResponse } from 'next/server'
import { requirePermission, requireUser } from '@/lib/access'
import { folderAccess, folderAccessFilter } from '@/lib/folder-access'
import { auth } from '@/lib/auth'
import { query, queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { downloadFile, deleteFile } from '@/lib/storage'
import { fail } from '@/lib/api-reply'

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; attachmentId: string }> }
) {
  const ctx = await requireUser(_request)
  if (ctx instanceof NextResponse) return ctx
  const session = await auth.api.getSession({ headers: _request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id, attachmentId } = await params

  // RBAC read scoping (audit 2026-07-23): gate the attachment download by the
  // PARENT document's folder permissions (the shared predicate in
  // lib/folder-access). Inaccessible → 404 (never leak existence).
  const access = folderAccess(ctx.perms, ctx.roleNames)
  const folder = folderAccessFilter(access, 4, { folderId: 'd.folder_id', nullable: true })
  const attachment = await queryOne(
    `SELECT da.storage_key, da.file_name, da.file_type
     FROM document_attachments da
     JOIN documents d ON da.document_id = d.id
     LEFT JOIN folders f ON d.folder_id = f.id
     WHERE da.id = $1 AND da.document_id = $2 AND da.organization_id = $3 AND d.deleted_at IS NULL ${folder.clause}`,
    [attachmentId, id, orgId, ...folder.params]
  )

  if (!attachment) {
    return fail(404, 'not_found', 'Attachment not found')
  }

  try {
    const { body, contentType, contentLength } = await downloadFile(attachment.storage_key)

    return new NextResponse(body as ReadableStream, {
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(contentLength),
        'Content-Disposition': `attachment; filename="${encodeURIComponent(attachment.file_name)}"`,
        'Cache-Control': 'private, max-age=3600',
      },
    })
  } catch (error) {
    console.error('Failed to download attachment:', error)
    return fail(500, 'internal_error', 'Failed to download file')
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; attachmentId: string }> }
) {
  const guard = await requirePermission(request, 'documents:delete')
  if (guard instanceof NextResponse) return guard
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()
  const { id, attachmentId } = await params

  const attachment = await queryOne(
    'SELECT id, storage_key FROM document_attachments WHERE id = $1 AND document_id = $2 AND organization_id = $3',
    [attachmentId, id, orgId]
  )

  if (!attachment) {
    return fail(404, 'not_found', 'Attachment not found')
  }

  try {
    await deleteFile(attachment.storage_key)
    await query('DELETE FROM document_attachments WHERE id = $1', [attachmentId])
    return new NextResponse(null, { status: 204 })
  } catch (error) {
    console.error('Failed to delete attachment:', error)
    return fail(500, 'internal_error', 'Failed to delete file')
  }
}
