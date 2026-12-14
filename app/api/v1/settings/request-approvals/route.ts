import { allows, requirePermission } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import {
  APPROVAL_CHAINS, APPROVAL_CHAIN_HELP, APPROVAL_CHAIN_LABELS, ORG_APPROVAL_CHAIN_KEY, isApprovalChain, orgApprovalChain,
} from '@/lib/request-routing'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'
import { fail, ok, serverError } from '@/lib/api-reply'

/**
 * The organization default for who approves service requests
 * (aegis_organization_details.settings.request_approval_chain; a missing key means
 * service_owner). A service with its own "Who approves" ignores it. Shown on
 * Settings > Services.
 *
 *   GET  staff    { chain, choices: [{ value, label, help }], canEdit }
 *   PUT  admins   { chain }  audited with the value before and after
 *
 * Changing it affects steps that start afterwards; a waiting step keeps its
 * approver.
 */
export async function GET(request: NextRequest) {
  const ctx = await requirePermission(request, 'settings:read')
  if (ctx instanceof NextResponse) return ctx
  try {
    const res = await pool.query(
      'SELECT settings FROM aegis_organization_details WHERE organization_id = $1', [ctx.orgId])
    return ok({
      chain: orgApprovalChain(res.rows[0]?.settings),
      choices: APPROVAL_CHAINS.map(c => ({ value: c, label: APPROVAL_CHAIN_LABELS[c], help: APPROVAL_CHAIN_HELP[c] })),
      canEdit: allows(ctx.perms, { level: 'admin' }),
    })
  } catch (error) {
    console.error('Error loading the approval default:', error)
    return serverError('Failed to load the approval default', error)
  }
}

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const body = await request.json().catch(() => null)
    if (!isApprovalChain(body?.chain)) {
      return fail(400, 'invalid_request', `chain must be one of: ${APPROVAL_CHAINS.join(', ')}`)
    }
    // The details row may not exist yet: create it with the setting. prev is
    // read (and locked) before the write, so `before` is the value replaced.
    const res = await pool.query(
      `WITH prev AS MATERIALIZED (
              SELECT settings FROM aegis_organization_details WHERE organization_id = $1 FOR UPDATE),
            saved AS (
              INSERT INTO aegis_organization_details (organization_id, settings)
              SELECT o.id, jsonb_build_object('${ORG_APPROVAL_CHAIN_KEY}', $2::text)
                FROM organizations o LEFT JOIN prev ON true WHERE o.id = $1
              ON CONFLICT (organization_id) DO UPDATE
                SET settings = jsonb_set(COALESCE(aegis_organization_details.settings, '{}'::jsonb),
                                         '{${ORG_APPROVAL_CHAIN_KEY}}', to_jsonb($2::text)),
                    updated_at = NOW()
              RETURNING organization_id)
       SELECT (SELECT settings FROM prev) AS before FROM saved`,
      [admin.orgId, body.chain],
    )
    if (res.rows.length === 0) return fail(404, 'not_found', 'Organization not found')
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'request_approval_default.update', actionCategory: 'settings',
      entityType: 'organization', entityId: admin.orgId, entityName: 'Who approves requests',
      oldValues: { [ORG_APPROVAL_CHAIN_KEY]: orgApprovalChain(res.rows[0].before) },
      newValues: { [ORG_APPROVAL_CHAIN_KEY]: body.chain },
      actorIp: getClientIp(request.headers),
    })
    return ok({ chain: body.chain })
  } catch (error) {
    console.error('Error saving the approval default:', error)
    return serverError('Failed to save the approval default', error)
  }
}
