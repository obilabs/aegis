import { auth } from '@/lib/auth'
import { isAdminRequest } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { contactTypeSql } from '@/lib/people-sql'
import { NextRequest, NextResponse } from 'next/server'
import { fail, listReply, readListQuery, serverError } from '@/lib/api-reply'

/**
 * GET /api/v1/people/trash: soft-deleted people not yet erased, newest
 * deletion first, `search`, `limit` and `cursor`. Administrators only.
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    const orgId = await getOrgId()

    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Forbidden')
    }

    const { searchParams } = new URL(request.url)
    const search = searchParams.get('search') || ''

    let whereClause = 'c.organization_id = $1 AND c.deleted_at IS NOT NULL AND c.erased_at IS NULL'
    const values: any[] = [orgId]
    let paramIndex = 2

    if (search) {
      whereClause += ` AND (c.first_name ILIKE $${paramIndex} OR c.last_name ILIKE $${paramIndex} OR c.email ILIKE $${paramIndex})`
      values.push(`%${search}%`)
      paramIndex++
    }

    values.push(q.limit + 1, q.offset)
    const result = await pool.query(
      `SELECT c.id, c.first_name, c.last_name, c.email, ${contactTypeSql('c', 'co')} AS contact_type,
              c.deleted_at, c.deleted_by AS deleted_by_user_id, c.deleted_reason AS delete_reason,
              NULL::text AS deleted_by_name,
              COALESCE(d.legal_hold, false) AS legal_hold,
              u.name as deleted_by_user_name
       FROM people c
       LEFT JOIN companies co ON co.id = c.company_id
       LEFT JOIN aegis_person_details d ON d.person_id = c.id
       LEFT JOIN accounts u ON u.id = c.deleted_by
       WHERE ${whereClause}
       ORDER BY c.deleted_at DESC, c.id
       LIMIT $${paramIndex++} OFFSET $${paramIndex}`,
      values
    )

    return listReply(result.rows, q)
  } catch (error) {
    console.error('Error fetching deleted contacts:', error)
    return serverError('Failed to fetch deleted contacts', error)
  }
}
