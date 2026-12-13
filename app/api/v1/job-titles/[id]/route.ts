import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { JOB_TITLE_COLUMNS } from '@/lib/directory-sql'
import { requireAdmin } from '@/lib/require-admin'
import { badRequest, conflict, noContent, notFound, ok, readCoreBody, serverError } from '@/lib/api-reply'
import { NextRequest, NextResponse } from 'next/server'

type Params = { params: Promise<{ id: string }> }

/** GET /api/v1/job-titles/{id}: core job_titles.get. Staff, as the list. */
export async function GET(request: NextRequest, { params }: Params) {
  const ctx = await requireStaff(request)
  if (ctx instanceof NextResponse) return ctx
  const { id } = await params
  try {
    const result = await pool.query(
      `SELECT ${JOB_TITLE_COLUMNS} FROM job_titles WHERE id = $1 AND organization_id = $2`,
      [id, ctx.orgId],
    )
    if (result.rows.length === 0) return notFound('Job title not found')
    return ok(result.rows[0])
  } catch (error) {
    console.error('Error fetching job title:', error)
    return serverError('Failed to fetch job title', error)
  }
}

/** PATCH /api/v1/job-titles/{id}: core job_titles.update. Administrators only, as before. */
export async function PATCH(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const body = await readCoreBody(request, 'job_titles.update')
  if (body instanceof NextResponse) return body
  const { id } = await params

  const updates: string[] = []
  const values: unknown[] = []
  if (body.name !== undefined) {
    if (!body.name.trim()) return badRequest('Name cannot be empty')
    values.push(body.name.trim())
    updates.push(`name = $${values.length}`)
  }
  if (body.description !== undefined) {
    values.push(body.description?.trim() || null)
    updates.push(`description = $${values.length}`)
  }
  if (body.is_active !== undefined) {
    values.push(body.is_active)
    updates.push(`is_active = $${values.length}`)
  }
  if (updates.length === 0) return badRequest('No fields to update')

  try {
    values.push(id, admin.orgId)
    const result = await pool.query(
      `UPDATE job_titles SET ${updates.join(', ')}, updated_at = NOW()
       WHERE id = $${values.length - 1} AND organization_id = $${values.length}
       RETURNING ${JOB_TITLE_COLUMNS}`,
      values,
    )
    if (result.rows.length === 0) return notFound('Job title not found')
    return ok(result.rows[0])
  } catch (error: any) {
    if (error?.code === '23505') return conflict('A job title with this name already exists')
    console.error('Error updating job title:', error)
    return serverError('Failed to update job title', error)
  }
}

/**
 * DELETE /api/v1/job-titles/{id}: core job_titles.delete (204). Removes the
 * job title and its entitlements. Administrators only, as before.
 */
export async function DELETE(request: NextRequest, { params }: Params) {
  const admin = await requireAdmin(request)
  if (admin instanceof NextResponse) return admin
  const { id } = await params
  try {
    const result = await pool.query(
      `DELETE FROM job_titles WHERE id = $1 AND organization_id = $2 RETURNING id`,
      [id, admin.orgId],
    )
    if (result.rows.length === 0) return notFound('Job title not found')
    return noContent()
  } catch (error) {
    console.error('Error deleting job title:', error)
    return serverError('Failed to delete job title', error)
  }
}
