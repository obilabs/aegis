/**
 * Organization Domains API
 * 
 * The organization's email domains. Self-signup from one of them makes a
 * staff person (lib/new-account.ts).
 */

import { isAdminRequest, requirePermission } from '@/lib/access'
import { NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import { pool } from '@/lib/db'
import { ensureGoogleProvider } from '@/lib/sign-in'
import { fail, ok, pageOf, readListQuery, serverError } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    // Get organization ID
    const orgResult = await pool.query('SELECT id FROM organizations ORDER BY created_at LIMIT 1')
    const organizationId = orgResult.rows[0]?.id

    if (!organizationId) {
      return pageOf([], q)
    }

    const result = await pool.query(`
      SELECT 
        id, domain, domain_type,
        is_verified, is_primary, allow_self_registration,
        require_email_verification, auto_approve_users,
        sso_enabled, sso_provider, description, created_at
      FROM organization_domains
      WHERE organization_id = $1
      ORDER BY is_primary DESC, domain ASC
    `, [organizationId])

    return pageOf(result.rows, q)
  } catch (error) {
    console.error('Failed to fetch domains:', error)
    return serverError('Failed to fetch domains', error)
  }
}

export async function POST(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return fail(401, 'unauthorized', 'Unauthorized')
    }

    // Check if user is admin
    if (!(await isAdminRequest(request))) {
      return fail(403, 'forbidden', 'Admin access required')
    }

    const body = await request.json()
    const {
      domain,
      domain_type,
      description,
      allow_self_registration,
      require_email_verification,
      auto_approve_users,
    } = body

    // Validate domain format
    const domainRegex = /^[a-z0-9]+([\-\.]{1}[a-z0-9]+)*\.[a-z]{2,}$/i
    if (!domainRegex.test(domain)) {
      return fail(400, 'invalid_request', 'Invalid domain format')
    }

    // Get organization ID
    const orgResult = await pool.query('SELECT id FROM organizations ORDER BY created_at LIMIT 1')
    const organizationId = orgResult.rows[0]?.id

    // Check if this is the first domain (make it primary)
    const existingCount = await pool.query(
      'SELECT COUNT(*) FROM organization_domains WHERE organization_id = $1',
      [organizationId]
    )
    const isPrimary = parseInt(existingCount.rows[0].count) === 0

    const result = await pool.query(`
      INSERT INTO organization_domains (
        organization_id, domain, domain_type,
        description, allow_self_registration, require_email_verification,
        auto_approve_users, is_primary
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [
      organizationId,
      domain.toLowerCase(),
      domain_type || 'internal',
      description || null,
      allow_self_registration !== false,
      require_email_verification === true,
      auto_approve_users !== false,
      isPrimary,
    ])
    // With Google configured, new accounts at the domain sign in with Google
    // (an internal domain rule, as at startup).
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await ensureGoogleProvider(client, organizationId)
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      console.error('Failed to add the Google rule for the new domain:', err)
    } finally {
      client.release()
    }

    return ok({ domain: result.rows[0] })
  } catch (error: any) {
    console.error('Failed to create domain:', error)
    
    if (error.code === '23505') { // Unique violation
      return fail(409, 'conflict', 'Domain already exists')
    }

    return serverError('Failed to create domain', error)
  }
}
