import { NextRequest, NextResponse } from 'next/server'
import { requireUser, allows, getTicketAccessFilter } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { z } from 'zod'
import { contactTypeSql } from '@/lib/people-sql'

const searchSchema = z.object({
  type: z.enum(['contact', 'asset', 'ticket', 'credential', 'document', 'service', 'kb_article', 'domain']),
  q: z.string().optional(),
  exclude: z.string().optional(), // comma-separated IDs to exclude
  limit: z.coerce.number().min(1).max(50).optional().default(20),
})

const QUERIES: Record<string, { sql: string; searchFields: string[]; idColumn: string }> = {
  contact: {
    sql: `SELECT c.id, c.first_name || ' ' || COALESCE(c.last_name, '') AS name,
            c.email AS subtitle, ${contactTypeSql('c', 'co')} AS type,
            'active' AS status
          FROM people c
          LEFT JOIN companies co ON co.id = c.company_id
          WHERE c.organization_id = $1 AND c.deleted_at IS NULL`,
    searchFields: ["c.first_name || ' ' || COALESCE(c.last_name, '')", 'c.email'],
    idColumn: 'c.id',
  },
  asset: {
    sql: `SELECT a.id, a.name, a.asset_tag AS subtitle,
            at.name AS type, a.status
          FROM assets a
          LEFT JOIN asset_types at ON a.type_id = at.id
          WHERE a.organization_id = $1 AND a.is_deleted = false`,
    searchFields: ['a.name', 'a.asset_tag', 'a.serial_number'],
    idColumn: 'a.id',
  },
  ticket: {
    sql: `SELECT t.id, 'TKT-' || LPAD(t.ticket_number::text, 4, '0') AS name,
            t.subject AS subtitle, tt.name AS type, ts.name AS status
          FROM tickets t
          LEFT JOIN ticket_types tt ON t.type_id = tt.id
          LEFT JOIN ticket_statuses ts ON t.status_id = ts.id
          WHERE t.organization_id = $1`,
    searchFields: ['t.subject', "CAST(t.ticket_number AS TEXT)"],
    idColumn: 't.id',
  },
  credential: {
    sql: `SELECT cr.id, cr.name, cr.username AS subtitle,
            cr.category AS type, NULL AS status
          FROM credentials cr
          WHERE cr.organization_id = $1 AND cr.is_deleted = false`,
    searchFields: ['cr.name', 'cr.username'],
    idColumn: 'cr.id',
  },
  document: {
    sql: `SELECT d.id, d.title AS name, NULL AS subtitle,
            NULL AS type, NULL AS status
          FROM documents d
          WHERE d.organization_id = $1 AND d.is_deleted = false`,
    searchFields: ['d.title'],
    idColumn: 'd.id',
  },
  // Services (migration 111): found by their own name, their vendor's, or
  // the name of one of their applications.
  service: {
    sql: `SELECT s.id, s.name, COALESCE(v.name, s.description) AS subtitle,
            s.kind AS type, CASE WHEN s.is_active THEN 'active' ELSE 'inactive' END AS status
          FROM services s
          LEFT JOIN companies v ON v.id = s.vendor_id
          WHERE s.organization_id = $1`,
    searchFields: ['s.name', 's.description', 'v.name',
      '(SELECT string_agg(ap.name, \' \') FROM applications ap WHERE ap.service_id = s.id)'],
    idColumn: 's.id',
  },
  kb_article: {
    sql: `SELECT a.id, a.title AS name, kc.name AS subtitle,
            CASE WHEN a.is_system THEN 'System' ELSE 'Custom' END AS type, a.status
          FROM kb_articles a
          LEFT JOIN kb_categories kc ON a.category_id = kc.id
          WHERE a.organization_id = $1 AND a.is_deleted = false AND a.status = 'published'`,
    searchFields: ['a.title', 'a.summary'],
    idColumn: 'a.id',
  },
  domain: {
    sql: `SELECT dm.id, dm.name, dm.registrar AS subtitle,
            NULL AS type, NULL AS status
          FROM domains dm
          WHERE dm.organization_id = $1 AND dm.is_active = true`,
    searchFields: ['dm.name'],
    idColumn: 'dm.id',
  },
}

export async function GET(request: NextRequest) {
  const guard = await requireUser(request)
  if (guard instanceof NextResponse) return guard

  const orgId = await getOrgId()
  const params = Object.fromEntries(request.nextUrl.searchParams)
  const parsed = searchSchema.safeParse(params)

  if (!parsed.success) {
    return NextResponse.json({ error: 'Invalid parameters', details: parsed.error.flatten() }, { status: 400 })
  }

  const { type, q, exclude, limit } = parsed.data
  // End users may only look up knowledge base articles they could read;
  // contacts, assets, credentials, documents, services, domains and other people's
  // tickets are staff data.
  const isStaff = allows(guard.perms, { level: 'staff' })
  if (type === 'credential' && !allows(guard.perms, { permission: 'credentials:read' })) {
    return NextResponse.json({ error: 'Requires the credentials:read permission' }, { status: 403 })
  }
  if (!isStaff && type !== 'kb_article') {
    return NextResponse.json({ error: 'Staff access required' }, { status: 403 })
  }
  const queryDef = QUERIES[type]

  if (!queryDef) {
    return NextResponse.json({ entities: [] })
  }

  try {
    let sql = queryDef.sql
    if (!isStaff) sql += ` AND a.visibility IN ('public', 'authenticated')`
    const queryParams: (string | number)[] = [orgId]
    let paramIndex = 2

    // Tickets: only those inside the caller's ticket_access scope.
    if (type === 'ticket') {
      const access = await getTicketAccessFilter(guard.userId, orgId, 't', paramIndex)
      sql += ` ${access.clause}`
      queryParams.push(...(access.params as string[]))
      paramIndex += access.params.length
    }

    // Search filter
    if (q && q.trim()) {
      const searchClauses = queryDef.searchFields.map(f => `${f} ILIKE $${paramIndex}`)
      sql += ` AND (${searchClauses.join(' OR ')})`
      queryParams.push(`%${q.trim()}%`)
      paramIndex++
    }

    // Exclude already-linked IDs
    if (exclude) {
      const excludeIds = exclude.split(',').filter(Boolean)
      if (excludeIds.length > 0) {
        const placeholders = excludeIds.map((_, i) => `$${paramIndex + i}`).join(',')
        sql += ` AND ${queryDef.idColumn} NOT IN (${placeholders})`
        queryParams.push(...excludeIds)
        paramIndex += excludeIds.length
      }
    }

    sql += ` ORDER BY name LIMIT $${paramIndex}`
    queryParams.push(limit)

    const result = await pool.query(sql, queryParams)

    return NextResponse.json({
      entities: result.rows.map((row: any) => ({
        id: row.id,
        name: row.name?.trim() || 'Unnamed',
        subtitle: row.subtitle || undefined,
        type: row.type || undefined,
        status: row.status || undefined,
      })),
    })
  } catch (error) {
    console.error(`Entity search failed for type ${type}:`, error)
    return NextResponse.json({ error: 'Search failed' }, { status: 500 })
  }
}
