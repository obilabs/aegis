/**
 * Settings > Departments: create keeps code and description, the list counts
 * the people in each department, and an admin can set the department head.
 *
 * Runs the real routes against a recording stand-in for the database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const DEPT = '00000000-0000-4000-8000-000000000201'
const DANA = '00000000-0000-4000-8000-000000000101'
const GONE = '00000000-0000-4000-8000-000000000102'

type Call = { sql: string; params: unknown[] }
let calls: Call[] = []

async function fakeQuery(sql: string, params: unknown[] = []) {
  calls.push({ sql, params })
  if (/INSERT INTO departments/.test(sql)) {
    return { rows: [{ id: DEPT, name: params[1], code: params[2], description: params[3] }] }
  }
  if (/SELECT 1 FROM people/.test(sql)) {
    return { rows: params[0] === DANA ? [{ '?column?': 1 }] : [] }
  }
  if (/^\s*UPDATE departments/.test(sql)) return { rows: [{ id: DEPT }] }
  if (/FROM departments d/.test(sql)) {
    return { rows: [{ id: DEPT, name: 'Engineering', head_contact_id: DANA, head_name: 'Dana Head', employee_count: 4 }] }
  }
  return { rows: [] }
}

vi.mock('@/lib/db', () => ({
  pool: { query: (sql: string, params?: unknown[]) => fakeQuery(sql, params) },
  query: vi.fn(),
  queryOne: vi.fn(),
}))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: async () => ({ user: { id: 'u1' } }) } } }))
vi.mock('@/lib/org', () => ({
  getOrgId: async () => ORG,
  getAuthContext: async () => ({ userId: 'u1', orgId: ORG }),
}))
vi.mock('@/lib/permissions', () => ({ hasPermission: async () => true }))
vi.mock('@/lib/access', () => ({ requireStaff: async () => ({ userId: 'u1' }) }))

const { POST: quickCreate } = await import('./quick/route')
const { GET: list } = await import('./route')
const { PATCH } = await import('./[id]/route')

const req = (method: string, body?: unknown) =>
  new NextRequest('http://x/api/portal/departments', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
const params = { params: Promise.resolve({ id: DEPT }) }

beforeEach(() => {
  calls = []
})

describe('departments', () => {
  it('create keeps the code and description', async () => {
    const res = await quickCreate(req('POST', { name: 'Engineering', code: 'ENG', description: 'Builds things' }))
    expect(res.status).toBe(201)
    const insert = calls.find((c) => /INSERT INTO departments/.test(c.sql))!
    expect(insert.params).toEqual([ORG, 'Engineering', 'ENG', 'Builds things'])
  })

  it('create with only a name still works (inline create on a contact)', async () => {
    const res = await quickCreate(req('POST', { name: 'Finance' }))
    expect(res.status).toBe(201)
    const insert = calls.find((c) => /INSERT INTO departments/.test(c.sql))!
    expect(insert.params).toEqual([ORG, 'Finance', null, null])
  })

  it('the list counts the people in each department instead of reading a stored number', async () => {
    const res = await list(req('GET'))
    expect(res.status).toBe(200)
    const sql = calls.find((c) => /FROM departments/.test(c.sql))!.sql
    expect(sql).toMatch(/COUNT\(\*\)[\s\S]*FROM people p[\s\S]*p\.department_id = d\.id[\s\S]*deleted_at IS NULL/)
    // The tree is walked, not read from stored columns.
    expect(sql).toMatch(/WITH RECURSIVE/)
    expect(sql).not.toMatch(/d\.(depth|path)\b/)
    expect(sql).not.toMatch(/d\.employee_count|,\s*employee_count\s*\n?\s*FROM departments/)
    const body = await res.json()
    expect(body.items[0]).toMatchObject({ employee_count: 4, head_name: 'Dana Head' })
  })

  it('an admin sets the department head', async () => {
    const res = await PATCH(req('PATCH', { head_contact_id: DANA }), params)
    expect(res.status).toBe(200)
    const update = calls.find((c) => /^\s*UPDATE departments/.test(c.sql))!
    expect(update.sql).toMatch(/head_id = \$3/)
    expect(update.params).toEqual([DEPT, ORG, DANA])
    expect(await res.json()).toMatchObject({ head_contact_id: DANA, head_name: 'Dana Head' })
  })

  it('the head can be cleared', async () => {
    const res = await PATCH(req('PATCH', { head_contact_id: null }), params)
    expect(res.status).toBe(200)
    const update = calls.find((c) => /^\s*UPDATE departments/.test(c.sql))!
    expect(update.params).toEqual([DEPT, ORG, null])
  })

  it('refuses a head who is not a current person of the organization', async () => {
    const res = await PATCH(req('PATCH', { head_contact_id: GONE }), params)
    expect(res.status).toBe(400)
    expect(calls.some((c) => /^\s*UPDATE departments/.test(c.sql))).toBe(false)
  })
})
