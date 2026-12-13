import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { query } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { fail, pageOf, readListQuery } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const orgId = await getOrgId()

  try {
    const templates = await query(
      `SELECT id, name, description, category, content, created_at
       FROM document_templates
       WHERE organization_id = $1 AND is_active = true
       ORDER BY category, name`,
      [orgId]
    )

    return pageOf(templates, q)
  } catch (error) {
    console.error('Failed to fetch templates:', error)
    return fail(500, 'internal_error', 'Failed to fetch templates')
  }
}
