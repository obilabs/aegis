import { auth } from '@/lib/auth'
import { requirePermission } from '@/lib/access'
import { query, queryOne } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { badRequest, conflict, created, notFound, pageOf, readJson, readListQuery, serverError, unauthorized } from '@/lib/api-reply'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

/**
 * GET /api/v1/delegations
 *
 * List delegations where current user is delegator or delegate.
 * Returns active and upcoming delegations.
 */
export async function GET(request: Request) {
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) return unauthorized()

    const orgId = await getOrgId()

    const itsmUser = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE email = $1 LIMIT 1`,
      [session.user.email]
    )
    if (!itsmUser) return notFound('User not found')

    const delegations = await query<{
      id: string
      delegator_id: string
      delegator_name: string
      delegate_id: string
      delegate_name: string
      scope: string
      reason: string | null
      starts_at: Date
      ends_at: Date
      is_active: boolean
      created_at: Date
    }>(
      `SELECT
        d.id, d.delegator_id, d.delegate_id,
        d.scope, d.reason, d.starts_at, d.ends_at,
        d.is_active, d.created_at,
        dr.name as delegator_name,
        de.name as delegate_name
      FROM user_delegations d
      JOIN accounts dr ON d.delegator_id = dr.id
      JOIN accounts de ON d.delegate_id = de.id
      WHERE d.organization_id = $1
        AND (d.delegator_id = $2 OR d.delegate_id = $2)
        AND d.is_active = true
        AND d.ends_at > NOW()
      ORDER BY d.starts_at ASC`,
      [orgId, itsmUser.id]
    )

    return pageOf(delegations.map((d) => ({
      id: d.id,
      delegator_id: d.delegator_id,
      delegator_name: d.delegator_name?.trim(),
      delegate_id: d.delegate_id,
      delegate_name: d.delegate_name?.trim(),
      scope: d.scope,
      reason: d.reason,
      starts_at: d.starts_at,
      ends_at: d.ends_at,
      is_active: d.is_active,
      created_at: d.created_at,
      is_mine: d.delegator_id === itsmUser.id,
    })), q)
  } catch (error) {
    console.error('Error fetching delegations:', error)
    return serverError('Failed to fetch delegations')
  }
}

const CreateDelegationSchema = z.object({
  delegate_id: z.string().uuid(),
  scope: z.enum(['queue', 'full']).default('queue'),
  reason: z.string().max(500).optional(),
  starts_at: z.string().datetime(),
  ends_at: z.string().datetime(),
})

/**
 * POST /api/v1/delegations
 *
 * Create a new delegation. Validates no self-delegation,
 * same org, valid date range, no overlapping active delegations.
 */
export async function POST(request: NextRequest) {
  const guard = await requirePermission(request, 'settings:write')
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) return unauthorized()

    const orgId = await getOrgId()

    const itsmUser = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE email = $1 LIMIT 1`,
      [session.user.email]
    )
    if (!itsmUser) return notFound('User not found')

    const body = await readJson(request)
    if (body instanceof NextResponse) return body
    const parsed = CreateDelegationSchema.safeParse(body)
    if (!parsed.success) return badRequest('Invalid input', parsed.error.flatten())

    const { delegate_id, scope, reason, starts_at, ends_at } = parsed.data

    // No self-delegation
    if (delegate_id === itsmUser.id) return badRequest('Cannot delegate to yourself')

    // Validate delegate exists in same org
    const delegate = await queryOne<{ id: string }>(
      `SELECT id FROM accounts WHERE id = $1 AND organization_id = $2`,
      [delegate_id, orgId]
    )
    if (!delegate) return notFound('Delegate not found in organization')

    // Check for overlapping active delegations
    const overlap = await queryOne<{ id: string }>(
      `SELECT id FROM user_delegations
       WHERE organization_id = $1
         AND delegator_id = $2
         AND is_active = true
         AND starts_at < $4
         AND ends_at > $3
       LIMIT 1`,
      [orgId, itsmUser.id, starts_at, ends_at]
    )
    if (overlap) return conflict('Overlapping delegation already exists')

    const result = await queryOne<{ id: string }>(
      `INSERT INTO user_delegations
       (organization_id, delegator_id, delegate_id, scope, reason, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id`,
      [orgId, itsmUser.id, delegate_id, scope, reason || null, starts_at, ends_at]
    )

    return created({ id: result!.id })
  } catch (error) {
    console.error('Error creating delegation:', error)
    return serverError('Failed to create delegation')
  }
}
