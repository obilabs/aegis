/**
 * Organization Domain API - Single Domain Operations
 */

import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { fail, ok, serverError } from '@/lib/api-reply'

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    // Check if user is admin
    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Admin access required')
    }

    const { id } = await params
    const body = await request.json()
    const {
      domain,
      domain_type,
      description,
      allow_self_registration,
      require_email_verification,
      auto_approve_users,
    } = body

    const result = await pool.query(`
      UPDATE organization_domains
      SET 
        domain = COALESCE($1, domain),
        domain_type = COALESCE($2, domain_type),
        description = $3,
        allow_self_registration = COALESCE($4, allow_self_registration),
        require_email_verification = COALESCE($5, require_email_verification),
        auto_approve_users = COALESCE($6, auto_approve_users),
        updated_at = NOW()
      WHERE id = $7
      RETURNING *
    `, [
      domain?.toLowerCase(),
      domain_type,
      description,
      allow_self_registration,
      require_email_verification,
      auto_approve_users,
      id,
    ])

    if (result.rows.length === 0) {
      return fail(404, 'not_found', 'Domain not found')
    }

    return ok({ domain: result.rows[0] })
  } catch (error) {
    console.error('Failed to update domain:', error)
    return serverError('Failed to update domain', error)
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    // Check if user is admin
    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Admin access required')
    }

    const { id } = await params

    // Check if it's the primary domain
    const domainResult = await pool.query(
      'SELECT is_primary FROM organization_domains WHERE id = $1',
      [id]
    )

    if (domainResult.rows[0]?.is_primary) {
      return fail(400, 'invalid_request', 'Cannot delete primary domain. Set another domain as primary first.')
    }

    await pool.query('DELETE FROM organization_domains WHERE id = $1', [id])

    return ok({ success: true })
  } catch (error) {
    console.error('Failed to delete domain:', error)
    return serverError('Failed to delete domain', error)
  }
}
