import { auth } from '@/lib/auth'
import { requireStaff } from '@/lib/access'
import { pool } from '@/lib/db'
import { getOrgId } from '@/lib/org'
import { contactTypeSql } from '@/lib/people-sql'
import { NextRequest, NextResponse } from 'next/server'

export async function GET(request: NextRequest) {
  const guard = await requireStaff(request)
  if (guard instanceof NextResponse) return guard
  try {
    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const orgId = await getOrgId()

    const result = await pool.query(`
      SELECT
        u.id,
        c.first_name,
        c.last_name,
        u.name,
        u.email,
        (SELECT string_agg(r.name, ', ' ORDER BY r.name)
           FROM account_roles ar JOIN roles r ON r.id = ar.role_id
          WHERE ar.account_id = u.id) as role,
        (u.status = 'active') as is_active,
        u.person_id as contact_id,
        ${contactTypeSql('c', 'co')} as contact_type,
        c.work_phone as contact_phone,
        c.mobile_phone as contact_mobile,
        c.company_id,
        co.name as company_name,
        c.department_id,
        d.name as department_name,
        c.job_title_id,
        jt.name as job_title_name,
        c.location_id,
        l.name as location_name
      FROM accounts u
      JOIN people c ON c.id = u.person_id
      LEFT JOIN companies co ON c.company_id = co.id
      LEFT JOIN departments d ON c.department_id = d.id
      LEFT JOIN job_titles jt ON c.job_title_id = jt.id
      LEFT JOIN locations l ON c.location_id = l.id
      WHERE u.organization_id = $1 AND u.status = 'active'
      ORDER BY c.first_name ASC, c.last_name ASC
    `, [orgId])

    return NextResponse.json({ users: result.rows })
  } catch (error) {
    console.error('Error fetching people:', error)
    return NextResponse.json({ error: 'Failed to fetch people' }, { status: 500 })
  }
}
