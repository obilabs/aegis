import { NextRequest, NextResponse } from 'next/server'
import { fail } from '@/lib/api-reply'
import { pool } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { attachmentDisposition, downloadFile } from '@/lib/storage'
import { findAccessibleTicket, UUID_RE } from '@/lib/ticket-attachments'

/** GET /api/v1/tickets/[id]/attachments/[attachmentId]: download. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; attachmentId: string }> },
) {
  const ctx = await getAuthContext(request)
  if (!ctx) return fail(401, 'unauthorized', 'Unauthorized')
  const { id, attachmentId } = await params
  if (!UUID_RE.test(attachmentId)) {
    return fail(404, 'not_found', 'Attachment not found')
  }

  try {
    const ticket = await findAccessibleTicket(id, ctx.userId, ctx.orgId)
    if (!ticket) return fail(404, 'not_found', 'Attachment not found')

    const res = await pool.query(
      `SELECT file_path, COALESCE(original_filename, filename) AS file_name
         FROM ticket_attachments WHERE id = $1 AND ticket_id = $2`,
      [attachmentId, id],
    )
    const row = res.rows[0]
    if (!row?.file_path) return fail(404, 'not_found', 'Attachment not found')

    const { body, contentType, contentLength } = await downloadFile(row.file_path)
    return new NextResponse(body as ReadableStream, {
      headers: {
        'Content-Type': contentType,
        ...(contentLength ? { 'Content-Length': String(contentLength) } : {}),
        'Content-Disposition': attachmentDisposition(row.file_name),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    console.error('Failed to download ticket attachment:', error)
    return fail(500, 'internal_error', 'Failed to download attachment')
  }
}
