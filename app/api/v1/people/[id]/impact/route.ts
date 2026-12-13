import { auth } from '@/lib/auth'
import { isAdminRequest } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, serverError } from '@/lib/api-reply'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const { id } = await params
    const orgId = await getOrgId()

    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Forbidden')
    }

    // Verify contact belongs to org
    const contactCheck = await pool.query(
      'SELECT id FROM people WHERE id = $1 AND organization_id = $2',
      [id, orgId]
    )
    if (contactCheck.rows.length === 0) {
      return fail(404, 'not_found', 'Contact not found')
    }

    const result = await pool.query(
      'SELECT person_erasure_impact($1) as impact',
      [id]
    )

    return ok({ impact: result.rows[0].impact })
  } catch (error) {
    console.error('Error fetching deletion impact:', error)
    return serverError('Failed to fetch deletion impact', error)
  }
}
