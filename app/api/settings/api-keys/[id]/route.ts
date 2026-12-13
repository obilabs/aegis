/**
 * Admin API Key — update & revoke.
 *
 * PATCH  /api/settings/api-keys/[id] — mutate name, scopes, rate_limit, expires_at
 * DELETE /api/settings/api-keys/[id] — revoke (revoked_at / revoked_by set)
 *
 * Admin only. The key hash itself can never be changed — rotation is a
 * revoke + reissue.
 *
 * PATCH on `scopes` is the way the migration banner "verify your
 * scopes" flow lands: admin reviews the auto-translated scope set,
 * tweaks if needed, and clears the `migrated_at` flag in the same
 * write so the banner goes away.
 */

import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { z } from 'zod'
import { AegisPermissionSchema } from '@/lib/roles'
import { auth } from '@/lib/auth'
import { pool, queryOne } from '@/lib/db'
import { adminFullKeyRefusal, apiKeyWriteRefusal } from '@/lib/api-key-scopes'
import { getOrgId } from '@/lib/org'

const UpdateKeySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  scopes: z.array(AegisPermissionSchema).min(1).optional(),
  ai_context_level: z.enum(['end_user', 'technician', 'admin']).optional(),
  rate_limit: z.number().int().min(0).max(100000).optional(),
  expires_at: z.string().datetime().optional().nullable(),
  // When the admin confirms the auto-migrated scopes are correct,
  // the UI patches with `acknowledge_migration: true` and we clear
  // the `migrated_at` flag so the per-key banner stops rendering.
  acknowledge_migration: z.boolean().optional(),
})

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!(await isAdminRequest(request))) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { id } = await params
    const body = await request.json()
    const parsed = UpdateKeySchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Validation failed', details: parsed.error.flatten() },
        { status: 400 },
      )
    }

    const orgId = await getOrgId()

    const existing = await queryOne<{ id: string; scopes: string[] | null }>(
      'SELECT id, scopes FROM api_keys WHERE id = $1 AND organization_id = $2',
      [id, orgId],
    )
    if (!existing) {
      return NextResponse.json({ error: 'API key not found' }, { status: 404 })
    }
    if (parsed.data.scopes !== undefined) {
      const adminFull = await adminFullKeyRefusal(pool, session.user.id, parsed.data.scopes, existing.scopes ?? [])
      if (adminFull) return NextResponse.json({ error: adminFull }, { status: 403 })
    }

    // Core columns live on api_keys; ai_context_level and migrated_at live
    // on aegis_api_key_details. Both writes go in one transaction.
    const updates: string[] = []
    const values: unknown[] = []
    let paramIndex = 1
    const data = parsed.data

    if (data.name !== undefined) {
      updates.push(`name = $${paramIndex++}`)
      values.push(data.name)
    }
    if (data.scopes !== undefined) {
      updates.push(`scopes = $${paramIndex++}::text[]`)
      values.push(data.scopes)
    }
    if (data.rate_limit !== undefined) {
      updates.push(`rate_limit_per_minute = $${paramIndex++}`)
      values.push(data.rate_limit || null) // 0 = no limit (NULL)
    }
    if (data.expires_at !== undefined) {
      updates.push(`expires_at = $${paramIndex++}`)
      values.push(data.expires_at)
    }
    const detailChange =
      data.ai_context_level !== undefined || data.acknowledge_migration === true

    if (updates.length === 0 && !detailChange) {
      return NextResponse.json({ error: 'No fields to update' }, { status: 400 })
    }

    const client = await pool.connect()
    let row: unknown
    try {
      await client.query('BEGIN')
      if (updates.length > 0) {
        values.push(id)
        values.push(orgId)
        await client.query(
          `UPDATE api_keys
              SET ${updates.join(', ')}
            WHERE id = $${paramIndex++} AND organization_id = $${paramIndex}`,
          values,
        )
      }
      if (detailChange) {
        // The details row may not exist yet; create it with the change.
        await client.query(
          `INSERT INTO aegis_api_key_details (api_key_id, ai_context_level)
           VALUES ($1, COALESCE($2, 'end_user'))
           ON CONFLICT (api_key_id) DO UPDATE
              SET ai_context_level = COALESCE($2, aegis_api_key_details.ai_context_level),
                  migrated_at = CASE WHEN $3 THEN NULL ELSE aegis_api_key_details.migrated_at END`,
          [id, data.ai_context_level ?? null, data.acknowledge_migration === true],
        )
      }
      const res = await client.query(
        `SELECT k.id, k.name, k.key_prefix, to_jsonb(k.scopes) AS permissions, k.scopes,
                k.rate_limit_per_minute AS rate_limit, k.expires_at,
                COALESCE(d.ai_context_level, 'end_user') AS ai_context_level,
                k.key_type, k.account_id AS key_owner_user_id,
                d.migrated_at, (k.revoked_at IS NULL) AS is_active, k.created_at
           FROM api_keys k
           LEFT JOIN aegis_api_key_details d ON d.api_key_id = k.id
          WHERE k.id = $1 AND k.organization_id = $2`,
        [id, orgId],
      )
      row = res.rows[0] ?? null
      await client.query('COMMIT')
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }

    return NextResponse.json(row)
  } catch (error) {
    const refused = apiKeyWriteRefusal(error)
    if (refused) return NextResponse.json({ error: refused.message }, { status: refused.status })
    console.error('Failed to update API key:', error)
    return NextResponse.json({ error: 'Failed to update API key' }, { status: 500 })
  }
}

// ---------------------------------------------------------------------------
// DELETE — revoke any key in the org (the row stays for the audit trail)
// ---------------------------------------------------------------------------

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session?.user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (!(await isAdminRequest(request))) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { id } = await params
    const orgId = await getOrgId()

    // Revoking twice keeps the first revocation's time and actor.
    const row = await queryOne(
      `UPDATE api_keys
          SET revoked_at = COALESCE(revoked_at, NOW()),
              revoked_by = CASE WHEN revoked_at IS NULL THEN $3::uuid ELSE revoked_by END,
              revoked_reason = CASE WHEN revoked_at IS NULL THEN 'revoked by an administrator'
                                    ELSE revoked_reason END
        WHERE id = $1 AND organization_id = $2
        RETURNING id, name, (revoked_at IS NULL) AS is_active`,
      [id, orgId, session.user.id],
    )

    if (!row) {
      return NextResponse.json({ error: 'API key not found' }, { status: 404 })
    }

    return NextResponse.json({ message: 'API key revoked', ...row })
  } catch (error) {
    console.error('Failed to revoke API key:', error)
    return NextResponse.json({ error: 'Failed to revoke API key' }, { status: 500 })
  }
}
