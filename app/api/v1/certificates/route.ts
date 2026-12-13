import { NextRequest, NextResponse } from 'next/server'
import { pageOf, readListQuery, serverError } from '@/lib/api-reply'
import { createRecord } from '@/lib/operations-records-api'
import { requireStaff } from '@/lib/access'
import { query } from '@/lib/db'
import { countLinkedItems } from '@/lib/item-links'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const orgId = guard.orgId

  try {
    const rows = await query(
      `SELECT
        c.id, c.name, c.domain_name, c.san_domains, c.issuer,
        c.issued_at, c.expires_at, c.serial_number, c.cert_type,
        c.is_wildcard, c.is_active, c.auto_renew, c.notes,
        c.domain_id, c.company_id,
        c.created_at, c.updated_at,
        d.name AS linked_domain_name,
        co.name AS company_name
      FROM certificates c
      LEFT JOIN domains d ON c.domain_id = d.id
      LEFT JOIN companies co ON c.company_id = co.id
      WHERE c.organization_id = $1 AND c.is_active = true
      ORDER BY c.expires_at ASC NULLS LAST`,
      [orgId]
    )

    const assetCounts = await countLinkedItems({
      orgId, itemType: 'certificate', itemIds: rows.map((r: any) => r.id), otherType: 'asset',
    })

    const now = new Date()
    const thirtyDays = 30 * 24 * 60 * 60 * 1000

    const certificates = rows.map((r: any) => {
      const expiresAt = r.expires_at ? new Date(r.expires_at) : null
      const isExpired = expiresAt ? expiresAt < now : false
      const isExpiring = expiresAt && !isExpired ? (expiresAt.getTime() - now.getTime()) < thirtyDays : false

      return {
        ...r,
        asset_count: assetCounts.get(r.id) ?? 0,
        isExpiring,
        isExpired,
        health: isExpired ? 'expired' : isExpiring ? 'expiring' : 'valid',
      }
    })

    return pageOf(certificates, q)
  } catch (error) {
    console.error('Failed to fetch certificates:', error)
    return serverError('Failed to fetch certificates')
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  return createRecord(request, 'certificates')
}
