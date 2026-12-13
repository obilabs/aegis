import { NextRequest, NextResponse } from 'next/server'
import { sealApiKey } from '@/lib/ai-provider-keys'
import { query } from '@/lib/db'
import { getAuthContext } from '@/lib/org'
import { isAdmin } from '@/lib/permissions'
import { logAudit, getClientIp } from '@/lib/audit'
import { fail, ok, serverError } from '@/lib/api-reply'

// PATCH - Update an AI provider (including embedding configuration)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { session, userId, orgId } = ctx

  // Authorization (audit C2): editing AI providers is admin-only.
  if (!(await isAdmin(userId))) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  try {
    const { id } = await params
    const body = await request.json()
    // The edit form sends a new key as `api_key`, blank meaning "keep the
    // current one". It is sealed before storage (lib/ai-provider-keys.ts); a
    // client never writes the stored column itself.
    delete body.api_key_encrypted
    if (typeof body.api_key === 'string') {
      if (body.api_key.trim() !== '') body.api_key_encrypted = sealApiKey(body.api_key)
      delete body.api_key
    }

    // Verify provider belongs to this organization
    const existing = await query<{ embedding_model: string | null }>(
      'SELECT id, embedding_model FROM ai_providers WHERE id = $1 AND organization_id = $2',
      [id, orgId]
    )

    if (existing.length === 0) {
      return fail(404, 'not_found', 'Provider not found')
    }

    const oldEmbeddingModel = existing[0].embedding_model

    // Build dynamic update
    const updates: string[] = []
    const values: any[] = []
    let paramIndex = 1

    const allowedFields = [
      'name', 'api_url', 'api_key_encrypted', 'is_active', 'is_default',
      'embedding_model', 'embedding_dimension', 'embedding_api_url',
    ]

    for (const field of allowedFields) {
      if (body[field] !== undefined) {
        updates.push(`${field} = $${paramIndex}`)
        values.push(body[field])
        paramIndex++
      }
    }

    if (updates.length === 0) {
      return fail(400, 'invalid_request', 'No updates provided')
    }

    updates.push(`updated_at = NOW()`)
    values.push(id, orgId)

    await query(
      `UPDATE ai_providers SET ${updates.join(', ')}
       WHERE id = $${paramIndex} AND organization_id = $${paramIndex + 1}`,
      values
    )

    logAudit({
      orgId, userId, action: 'ai_provider.update', actionCategory: 'settings',
      entityType: 'ai_providers', entityId: id,
      newValues: Object.fromEntries(
        Object.entries(body).filter(([k]) => k !== 'api_key_encrypted')
      ),
      actorIp: getClientIp(request.headers),
    })

    // If embedding model changed and is now set, trigger bulk embedding
    const newEmbeddingModel = body.embedding_model
    if (newEmbeddingModel && newEmbeddingModel !== oldEmbeddingModel) {
      try {
        const { queueBulkEmbedding } = await import('@/lib/queue')
        const result = await queueBulkEmbedding(orgId)
        return ok({
          embeddingJobsQueued: result.queued,
        })
      } catch (err) {
        console.error('[AI Settings] Failed to queue bulk embedding:', err)
      }
    }

    return ok({ success: true })
  } catch (error) {
    console.error('Error updating AI provider:', error)
    return serverError('Failed to update provider', error)
  }
}

// DELETE - Remove an AI provider
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const ctx = await getAuthContext(request)
  if (!ctx) {
    return fail(401, 'unauthorized', 'Unauthorized')
  }

  const { userId, orgId } = ctx

  // Authorization (audit C2): deleting AI providers is admin-only.
  if (!(await isAdmin(userId))) {
    return fail(403, 'forbidden', 'Admin access required')
  }

  try {
    const { id } = await params

    // Verify provider belongs to this organization
    const existing = await query(
      'SELECT id FROM ai_providers WHERE id = $1 AND organization_id = $2',
      [id, orgId]
    )

    if (existing.length === 0) {
      return fail(404, 'not_found', 'Provider not found')
    }

    // Delete provider (ai_models cascade automatically via FK)
    await query('DELETE FROM ai_providers WHERE id = $1 AND organization_id = $2', [id, orgId])

    logAudit({
      orgId, userId, action: 'ai_provider.delete', actionCategory: 'delete',
      entityType: 'ai_providers', entityId: id,
      actorIp: getClientIp(request.headers),
    })

    return ok({ success: true })
  } catch (error) {
    console.error('Error deleting AI provider:', error)
    return serverError('Failed to delete provider', error)
  }
}
