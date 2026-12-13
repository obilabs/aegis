import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { NextRequest, NextResponse } from 'next/server'
import { badRequest, notFound, ok, readJson, serverError, unauthorized } from '@/lib/api-reply'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return unauthorized()
    }

    const orgId = await getOrgId()
    const { id } = await params
    const body = await readJson<Record<string, any>>(request)
    if (body instanceof NextResponse) return body
    const { delegate_to } = body

    if (!delegate_to) {
      return badRequest('Delegate user is required')
    }

    // Verify request exists and is pending
    const reqResult = await pool.query(
      `SELECT id, status FROM service_requests
       WHERE id = $1 AND organization_id = $2 AND status = 'pending_approval'`,
      [id, orgId]
    )

    if (reqResult.rows.length === 0) {
      return notFound('Request not found or not pending')
    }

    // Verify delegate user exists in the same org
    const userResult = await pool.query(
      `SELECT id FROM accounts WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`,
      [delegate_to, orgId]
    )

    if (userResult.rows.length === 0) {
      return notFound('Delegate user not found')
    }

    // Update the request notes to track delegation
    await pool.query(
      `UPDATE service_requests
       SET notes = COALESCE(notes, '') || E'\nDelegated by ' || $3 || ' to user ' || $4 || ' at ' || NOW()::text,
           updated_at = NOW()
       WHERE id = $1 AND organization_id = $2`,
      [id, orgId, session.user.email, delegate_to]
    )

    return ok({ delegated_to: delegate_to })
  } catch (error) {
    console.error('Error delegating request:', error)
    return serverError('Failed to delegate request')
  }
}
