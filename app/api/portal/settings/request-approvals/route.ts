import { allows, requireStaff } from '@/lib/access'
import { getClientIp, logAudit } from '@/lib/audit'
import { pool } from '@/lib/db'
import {
  APPROVAL_CHAINS, APPROVAL_CHAIN_HELP, APPROVAL_CHAIN_LABELS, ORG_APPROVAL_CHAIN_KEY, isApprovalChain, orgApprovalChain,
} from '@/lib/request-routing'
import { requireAdmin } from '@/lib/require-admin'
import { NextRequest, NextResponse } from 'next/server'

/**
 * The organization default for who approves service requests
 * (organizations.settings.request_approval_chain; a missing key means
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
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  try {
    const res = await pool.query('SELECT settings FROM organizations WHERE id = $1', [ctx.orgId])
    return NextResponse.json({
      chain: orgApprovalChain(res.rows[0]?.settings),
      choices: APPROVAL_CHAINS.map(c => ({ value: c, label: APPROVAL_CHAIN_LABELS[c], help: APPROVAL_CHAIN_HELP[c] })),
      canEdit: allows(ctx.perms, { level: 'admin' }),
    })
  } catch (error) {
    console.error('Error loading the approval default:', error)
    return NextResponse.json({ error: 'Failed to load the approval default' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  try {
    const body = await request.json().catch(() => null)
    if (!isApprovalChain(body?.chain)) {
      return NextResponse.json({ error: `chain must be one of: ${APPROVAL_CHAINS.join(', ')}` }, { status: 400 })
    }
    const res = await pool.query(
      `WITH prev AS (SELECT id, settings FROM organizations WHERE id = $1 FOR UPDATE)
       UPDATE organizations o
          SET settings = jsonb_set(COALESCE(o.settings, '{}'::jsonb), '{${ORG_APPROVAL_CHAIN_KEY}}', to_jsonb($2::text)),
              updated_at = NOW()
         FROM prev
        WHERE o.id = prev.id
       RETURNING prev.settings AS before`,
      [admin.orgId, body.chain],
    )
    if (res.rows.length === 0) return NextResponse.json({ error: 'Organization not found' }, { status: 404 })
    logAudit({
      orgId: admin.orgId, userId: admin.userId, action: 'request_approval_default_updated', actionCategory: 'settings',
      entityType: 'organization', entityId: admin.orgId, entityName: 'Who approves requests',
      oldValues: { [ORG_APPROVAL_CHAIN_KEY]: orgApprovalChain(res.rows[0].before) },
      newValues: { [ORG_APPROVAL_CHAIN_KEY]: body.chain },
      actorIp: getClientIp(request.headers),
    })
    return NextResponse.json({ chain: body.chain })
  } catch (error) {
    console.error('Error saving the approval default:', error)
    return NextResponse.json({ error: 'Failed to save the approval default' }, { status: 500 })
  }
}
