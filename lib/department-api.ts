/** Shared by /api/v1/departments (core departments.*). */
import type { NextResponse } from 'next/server'
import { badRequest, conflict } from '@/lib/api-reply'
import { DEPARTMENT_SELECT } from '@/lib/directory-sql'

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> }

export async function loadDepartment(db: Db, id: string, orgId: string): Promise<Record<string, unknown> | null> {
  const r = await db.query(`${DEPARTMENT_SELECT} WHERE d.id = $1 AND d.organization_id = $2`, [id, orgId])
  return r.rows[0] ?? null
}

/**
 * The head is a current person, the cost center an active one, and the
 * parent an active department of this organization that is not the
 * department itself or below it.
 */
export async function departmentRefsProblem(
  db: Db, orgId: string, id: string | null,
  body: { parent_id?: string | null; head_id?: string | null; cost_center_id?: string | null },
): Promise<string | null> {
  if (body.head_id) {
    const r = await db.query(`SELECT 1 FROM people WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`, [body.head_id, orgId])
    if (!r.rows.length) return 'Choose a current person as the head'
  }
  if (body.cost_center_id) {
    const r = await db.query(`SELECT 1 FROM cost_centers WHERE id = $1 AND organization_id = $2 AND is_active`, [body.cost_center_id, orgId])
    if (!r.rows.length) return 'Choose an active cost center'
  }
  if (body.parent_id) {
    const r = await db.query(`SELECT 1 FROM departments WHERE id = $1 AND organization_id = $2 AND is_active`, [body.parent_id, orgId])
    if (!r.rows.length) return 'Choose an active department as the parent'
    if (id) {
      const loop = await db.query(
        `WITH RECURSIVE up AS (
           SELECT id, parent_id, 0 AS lvl FROM departments WHERE id = $1
           UNION ALL
           SELECT d.id, d.parent_id, up.lvl + 1 FROM departments d JOIN up ON d.id = up.parent_id WHERE up.lvl < 50
         ) SELECT 1 FROM up WHERE id = $2`,
        [body.parent_id, id],
      )
      if (loop.rows.length) return 'A department cannot sit below itself'
    }
  }
  return null
}

export function departmentWriteRefusal(error: unknown): NextResponse | null {
  const e = error as { code?: string }
  if (e?.code === '23505') return conflict('A department with this name already exists')
  if (e?.code === '23503') return badRequest('A department, person or cost center named here does not exist')
  return null
}
