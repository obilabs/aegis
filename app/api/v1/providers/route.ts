import { pool } from '@/lib/db'
import { requirePermission } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { logAudit, getClientIp } from '@/lib/audit'
import { NextRequest, NextResponse } from 'next/server'
import { pageOf, readListQuery, serverError, unauthorized } from '@/lib/api-reply'

export async function GET(request: NextRequest) {
  const guard = await requirePermission(request, 'settings:read')
  if (guard instanceof NextResponse) return guard
  try {
    const q = readListQuery(request)
    if (q instanceof NextResponse) return q
    const ctx = await getAuthContext(request)
    if (!ctx) return unauthorized()

    const { userId, orgId } = ctx

    const result = await pool.query(`
      SELECT
        sp.id,
        sp.provider_id,
        sp.provider_name,
        sp.provider_domain,
        sp.contact_email,
        sp.status,
        sp.contract_type,
        sp.contract_end,
        sp.created_at,
        COALESCE(pu.active_users, 0)::int as active_users,
        COALESCE(al.total_actions_30d, 0)::int as total_actions_30d,
        al.last_activity_at
      FROM service_providers sp
      LEFT JOIN (
        -- provider_users has no organization_id; it is scoped through
        -- provider_id, and the outer query already limits providers to this org.
        SELECT provider_id, COUNT(*) as active_users
        FROM provider_users
        WHERE is_active = true
        GROUP BY provider_id
      ) pu ON sp.id = pu.provider_id
      LEFT JOIN (
        -- Provider actions are core audit_logs rows with actor_type
        -- 'provider', actor_id the vendor or MTP pairing key the firm acted
        -- through. Counted per key, then summed per provider name (the key's
        -- provider name, else the key's name).
        SELECT
          COALESCE(d.provider_name, k.name) AS provider_name,
          SUM(per_key.actions_30d) AS total_actions_30d,
          MAX(per_key.last_at) AS last_activity_at
        FROM (
          SELECT a.actor_id,
                 COUNT(*) FILTER (WHERE a.created_at >= NOW() - INTERVAL '30 days') AS actions_30d,
                 MAX(a.created_at) AS last_at
            FROM audit_logs a
           WHERE a.organization_id = $1 AND a.actor_type = 'provider'
           GROUP BY a.actor_id
        ) per_key
        JOIN api_keys k ON k.id = per_key.actor_id
        LEFT JOIN aegis_api_key_details d ON d.api_key_id = k.id
        GROUP BY COALESCE(d.provider_name, k.name)
      ) al ON sp.provider_name = al.provider_name
      WHERE sp.organization_id = $1
      ORDER BY sp.status ASC, sp.provider_name ASC
    `, [orgId])

    // Get access grants for each provider
    const grants = await pool.query(`
      SELECT
        g.id,
        g.provider_id,
        g.name,
        g.permissions,
        g.is_active,
        g.valid_until
      FROM provider_access_grants g
      WHERE g.organization_id = $1
      ORDER BY g.is_active DESC, g.name ASC
    `, [orgId])

    // Group grants by provider_id
    const grantsByProvider: Record<string, typeof grants.rows> = {}
    for (const grant of grants.rows) {
      const pid = grant.provider_id
      if (!grantsByProvider[pid]) grantsByProvider[pid] = []
      grantsByProvider[pid].push(grant)
    }

    // Attach grants to providers
    const providers = result.rows.map(p => ({
      ...p,
      access_grants: grantsByProvider[p.id] || [],
    }))

    logAudit({
      orgId, userId, action: 'provider.view', actionCategory: 'view',
      entityType: 'providers', entityName: 'service_providers',
      newValues: { providerCount: providers.length },
      actorIp: getClientIp(request.headers),
    })

    return pageOf(providers, q)
  } catch (error) {
    console.error('Error fetching providers:', error)
    return serverError('Failed to fetch providers')
  }
}
