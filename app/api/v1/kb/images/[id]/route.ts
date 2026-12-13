/**
 * Serves a knowledge-base image (kb_images) to someone who may read at least
 * one article that shows it: the image has exactly its article's permission.
 * Images in public articles work on the public site; images in internal or
 * private articles stay with that audience; images in drafts or archived
 * articles are only for knowledge-base staff, as the articles are.
 */
import { NextRequest, NextResponse } from 'next/server'
import { fail } from '@/lib/api-reply'
import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { getOrgId, getUserId } from '@/lib/org'
import { downloadFile } from '@/lib/storage'
import { isKbStaff, kbVisibilityPredicate, resolveKbViewer } from '@/lib/kb-visibility'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const notFound = () => fail(404, 'not_found', 'Not found')

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID.test(id)) return notFound()
  const orgId = await getOrgId().catch(() => null)
  if (!orgId) return notFound()

  const image = await pool.query(
    `SELECT storage_key, content_type FROM kb_images WHERE id = $1 AND organization_id = $2 AND storage_key NOT LIKE 'pending:%'`,
    [id, orgId],
  )
  if (!image.rowCount) return notFound()

  let userId: string | null = null
  let contactId: string | null = null
  const session = await auth.api.getSession({ headers: request.headers }).catch(() => null)
  if (session) {
    userId = await getUserId(session.user.email).catch(() => null)
    if (userId) {
      const r = await pool.query('SELECT person_id AS contact_id FROM accounts WHERE id = $1', [userId])
      contactId = r.rows[0]?.contact_id ?? null
    }
  }
  const viewer = await resolveKbViewer(userId, contactId)
  const visibility = kbVisibilityPredicate(viewer, { alias: 'a', startIndex: 3 })
  const allowed = await pool.query(
    `SELECT 1 FROM kb_articles a
      WHERE a.organization_id = $1 AND a.is_deleted = false
        AND strpos(a.content, $2) > 0 AND ${visibility.sql}
        AND (a.status = 'published' OR ${isKbStaff(viewer) ? 'TRUE' : 'FALSE'})
      LIMIT 1`,
    [orgId, `/api/v1/kb/images/${id}`, ...visibility.params],
  )
  if (!allowed.rowCount) return notFound()

  try {
    const { body, contentLength } = await downloadFile(image.rows[0].storage_key)
    return new NextResponse(body as ReadableStream, {
      headers: {
        'Content-Type': image.rows[0].content_type,
        'Content-Length': String(contentLength),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return notFound()
  }
}
