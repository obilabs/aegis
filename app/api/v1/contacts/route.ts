import { requireScope } from '@/lib/require-scope'
import { actsAsAccount } from '@/lib/api-auth'
import { hasPermission } from '@obilabs/core'
import { pool } from '@/lib/db'
import { contactTypeIsSql, contactTypeSql } from '@/lib/people-sql'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  const ctx = await requireScope(request, 'people:read')
  if (ctx instanceof NextResponse) return ctx

  try {
    const url = new URL(request.url)
    const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10))
    const perPage = Math.min(100, Math.max(1, parseInt(url.searchParams.get('per_page') || '50', 10)))
    const offset = (page - 1) * perPage
    const type = url.searchParams.get('type')
    const search = url.searchParams.get('search')
    const includeDeleted = url.searchParams.get('include_deleted') === 'true'

    // Deleted people are the trash, which only an administrator opens in the
    // portal; a session or personal key follows the same rule.
    if (includeDeleted && actsAsAccount(ctx) && !hasPermission(ctx.permissions, 'admin:full')) {
      return NextResponse.json(
        { error: 'insufficient_scope', message: 'Only an administrator can list deleted people.', required_scope: 'admin:full' },
        { status: 403 },
      )
    }

    const conditions: string[] = ['c.organization_id = $1']

    if (!includeDeleted) {
      conditions.push('c.deleted_at IS NULL')
    }
    const values: (string | number)[] = [ctx.orgId]
    let idx = 2

    if (type) {
      conditions.push(contactTypeIsSql('c', `$${idx++}`))
      values.push(type)
    }
    if (search) {
      conditions.push(`(c.first_name ILIKE $${idx} OR c.last_name ILIKE $${idx} OR c.email ILIKE $${idx})`)
      values.push(`%${search}%`)
      idx++
    }

    const where = conditions.join(' AND ')

    const [contactsResult, countResult] = await Promise.all([
      pool.query(`
        SELECT
          c.id, c.first_name, c.last_name, c.email, c.work_phone AS phone,
          ${contactTypeSql('c', 'cl')} AS contact_type,
          jt.name AS job_title, dep.name AS department,
          (c.deleted_at IS NULL) AS is_active, (c.deleted_at IS NOT NULL) AS is_deleted,
          c.deleted_at, c.created_at, c.updated_at,
          cl.name as company_name
        FROM people c
        LEFT JOIN companies cl ON c.company_id = cl.id
        LEFT JOIN job_titles jt ON jt.id = c.job_title_id
        LEFT JOIN departments dep ON dep.id = c.department_id
        WHERE ${where}
        ORDER BY c.last_name ASC, c.first_name ASC
        LIMIT $${idx++} OFFSET $${idx++}
      `, [...values, perPage, offset]),
      pool.query(`
        SELECT COUNT(*)::int as total FROM people c WHERE ${where}
      `, values),
    ])

    return NextResponse.json({
      data: contactsResult.rows,
      meta: {
        page,
        per_page: perPage,
        total: countResult.rows[0].total,
        total_pages: Math.ceil(countResult.rows[0].total / perPage),
      },
    })
  } catch (error) {
    console.error('v1 contacts GET error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
