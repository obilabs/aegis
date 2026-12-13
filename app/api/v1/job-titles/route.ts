import { requireStaff } from '@/lib/access'
import { requireAdmin } from '@/lib/require-admin'
import { pool } from '@/lib/db'
import { JOB_TITLE_COLUMNS } from '@/lib/directory-sql'
import { badRequest, conflict, created, listReply, readCoreBody, readListQuery, serverError } from '@/lib/api-reply'
import { NextRequest, NextResponse } from 'next/server'

const COLUMNS = JOB_TITLE_COLUMNS

/**
 * GET /api/v1/job-titles: core's job_titles.list, the active job titles
 * (pickers and KB audience targeting). `include_inactive=true` adds the
 * inactive ones (Settings > Job Titles). Staff only, as before.
 */
export async function GET(request: NextRequest) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const all = new URL(request.url).searchParams.get('include_inactive') === 'true'
  try {
    const result = await pool.query(`
      SELECT ${COLUMNS}
      FROM job_titles
      WHERE organization_id = $1 AND (is_active = true OR $4::boolean)
      ORDER BY name ASC, id
      LIMIT $2 OFFSET $3
    `, [ctx.orgId, q.limit + 1, q.offset, all])

    return listReply(result.rows, q)
  } catch (error) {
    console.error('Error fetching job titles:', error)
    return serverError('Failed to fetch job titles')
  }
}

/**
 * POST /api/v1/job-titles: core's job_titles.create (the "create new" of a
 * job title picker). Administrators only, as before.
 */
export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const body = await readCoreBody(request, 'job_titles.create')
  if (body instanceof NextResponse) return body
  if (!body.name.trim()) return badRequest('A job title needs a name.')
  try {
    const result = await pool.query(`
      INSERT INTO job_titles (organization_id, name, description, is_active, created_by)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING ${COLUMNS}
    `, [admin.orgId, body.name.trim(), body.description?.trim() || null, body.is_active ?? true, admin.userId])

    return created(result.rows[0])
  } catch (error: any) {
    if (error?.code === '23505') return conflict('A job title with this name already exists')
    console.error('Error creating job title:', error)
    return serverError('Failed to create job title')
  }
}
