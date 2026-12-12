import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const quickCreateSchema = z.object({
  name: z.string().min(1).max(200),
  // Settings > Departments sends these too; the inline "Create Department" in a
  // contact form sends only the name.
  code: z.string().max(20).optional().nullable(),
  description: z.string().max(1000).optional().nullable(),
})

export async function POST(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()
    const body = await request.json()
    const parsed = quickCreateSchema.safeParse(body)

    if (!parsed.success) {
      return NextResponse.json({ error: 'Validation failed', details: parsed.error.flatten() }, { status: 400 })
    }

    const result = await pool.query(`
      INSERT INTO departments (organization_id, name, code, description, is_active)
      VALUES ($1, $2, $3, $4, true)
      RETURNING id, name, code, description
    `, [orgId, parsed.data.name.trim(), parsed.data.code?.trim() || null, parsed.data.description?.trim() || null])

    return NextResponse.json(result.rows[0], { status: 201 })
  } catch (error: any) {
    if (error?.code === '23505') {
      return NextResponse.json({ error: 'A department with this name already exists' }, { status: 409 })
    }
    console.error('Error creating department:', error)
    return NextResponse.json({ error: 'Failed to create department' }, { status: 500 })
  }
}
