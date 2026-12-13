import { NextRequest, NextResponse } from 'next/server'
import { pageOf, readListQuery, serverError } from '@/lib/api-reply'
import { createRecord } from '@/lib/operations-records-api'
import { requireStaff } from '@/lib/access'
import { query } from '@/lib/db'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const orgId = guard.orgId

  try {
    const rows = await query(
      `SELECT
        d.id, d.name, d.description, d.registrar, d.registrar_url,
        d.registered_at, d.expires_at, d.auto_renew,
        d.nameservers, d.dns_provider, d.webhost, d.mail_provider,
        d.is_active, d.is_important, d.notes, d.tags,
        d.company_id, d.created_at, d.updated_at,
        co.name AS company_name,
        (SELECT COUNT(*)::int FROM dns_records dr WHERE dr.domain_id = d.id) AS record_count,
        (SELECT COUNT(*)::int FROM certificates c WHERE c.domain_id = d.id AND c.is_active = true) AS cert_count
      FROM domains d
      LEFT JOIN companies co ON d.company_id = co.id
      WHERE d.organization_id = $1 AND d.is_active = true
      ORDER BY d.name`,
      [orgId]
    )

    const now = new Date()
    const thirtyDays = 30 * 24 * 60 * 60 * 1000

    const domains = rows.map((r: any) => {
      const expiresAt = r.expires_at ? new Date(r.expires_at) : null
      return {
        ...r,
        isExpiring: expiresAt ? (expiresAt.getTime() - now.getTime()) < thirtyDays && expiresAt > now : false,
        isExpired: expiresAt ? expiresAt < now : false,
      }
    })

    return pageOf(domains, q)
  } catch (error) {
    console.error('Failed to fetch domains:', error)
    return serverError('Failed to fetch domains')
  }
}

export async function POST(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  return createRecord(request, 'domains')
}
