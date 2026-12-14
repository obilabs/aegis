/**
 * The group routes (lib/group-routes.ts) against a recording database.
 *
 * Fails if the built-in All staff group can be renamed, edited, given rules
 * or members by hand, or deleted through the routes; if a member removal
 * bypasses the audited database function; or if a rule may test a column
 * that is not a rule field.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const GROUP = '11111111-1111-4111-8111-111111111111'
const PERSON = '22222222-2222-4222-8222-222222222222'
const ACTOR = '33333333-3333-4333-8333-333333333333'
const ORG = '44444444-4444-4444-8444-444444444444'

let groupRow: Record<string, unknown> | null
const sql: string[] = []
const params: unknown[][] = []

function answer(text: string, values: unknown[] = []) {
  sql.push(text)
  params.push(values)
  if (/FROM groups g WHERE g\.id = \$1/.test(text) || /FROM aegis_asset_groups g WHERE g\.id = \$1/.test(text)) {
    return { rows: groupRow ? [groupRow] : [], rowCount: groupRow ? 1 : 0 }
  }
  if (/aegis_remove_group_member/.test(text)) return { rows: [{ removed: true }], rowCount: 1 }
  if (/aegis_add_group_member/.test(text)) return { rows: [{ added: true }], rowCount: 1 }
  return { rows: [], rowCount: 0 }
}

vi.mock('@/lib/db', () => ({
  pool: {
    query: vi.fn(async (text: string, values?: unknown[]) => answer(text, values)),
    connect: vi.fn(async () => ({
      query: vi.fn(async (text: string, values?: unknown[]) => answer(text, values)),
      release: vi.fn(),
    })),
  },
}))
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(), getClientIp: () => '127.0.0.1' }))

const { itemRoutes, listRoutes, memberRoutes, memberItemRoutes, ruleRoutes } = await import('./group-routes')

const ctx = { userId: ACTOR, orgId: ORG, email: 'a@example.test', perms: { permissions: [], ticketAccess: 'all', adminAccess: true }, roleNames: [] } as never
const req = (method: string, body?: unknown) =>
  new NextRequest(`https://aegis.example/api/v1/groups/${GROUP}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
const p = <T extends Record<string, string>>(v: T) => ({ params: Promise.resolve(v) })

const allStaff = { id: GROUP, name: 'All staff', membership_type: 'dynamic', rule_logic: 'and', builtin: 'all_staff' }
const assigned = { id: GROUP, name: 'Hand picked', membership_type: 'assigned', rule_logic: 'and', builtin: null }
const dynamic = { id: GROUP, name: 'Engineers', membership_type: 'dynamic', rule_logic: 'and', builtin: null }

beforeEach(() => {
  sql.length = 0
  params.length = 0
  groupRow = null
})

const writes = () => sql.filter(s => /^\s*(UPDATE|DELETE|INSERT)|aegis_(add|remove|delete)_/.test(s))

describe('the built-in All staff group', () => {
  beforeEach(() => { groupRow = allStaff })

  it('cannot be renamed', async () => {
    const res = await itemRoutes('people').PATCH(req('PATCH', { name: 'Everyone' }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(409)
    expect(writes()).toEqual([])
  })

  it('cannot be deleted', async () => {
    const res = await itemRoutes('people').DELETE(req('DELETE'), ctx, p({ id: GROUP }))
    expect(res.status).toBe(409)
    expect(writes()).toEqual([])
  })

  it('takes no members by hand, and none can be removed', async () => {
    const add = await memberRoutes('people').POST(req('POST', { person_id: PERSON }), ctx, p({ id: GROUP }))
    expect(add.status).toBe(409)
    const remove = await memberItemRoutes('people').DELETE(req('DELETE'), ctx, p({ id: GROUP, personId: PERSON }))
    expect(remove.status).toBe(409)
    expect(writes()).toEqual([])
  })

  it('takes no rules', async () => {
    const res = await ruleRoutes('people').POST(req('POST', { field: 'person_type', operator: 'equals', value: 'contact' }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(409)
    expect(writes()).toEqual([])
  })
})

describe('members', () => {
  it('are removed only through the audited function, naming the actor', async () => {
    groupRow = assigned
    const res = await memberItemRoutes('people').DELETE(req('DELETE'), ctx, p({ id: GROUP, personId: PERSON }))
    expect(res.status).toBe(204)
    const i = sql.findIndex(s => /aegis_remove_group_member\(\$1, \$2, \$3\)/.test(s))
    expect(i).toBeGreaterThanOrEqual(0)
    expect(params[i]).toEqual([GROUP, PERSON, ACTOR])
    expect(sql.some(s => /DELETE FROM group_members/.test(s))).toBe(false)
  })

  it('are added to an assigned group through the audited function', async () => {
    groupRow = assigned
    const res = await memberRoutes('people').POST(req('POST', { person_id: PERSON }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(201)
    const i = sql.findIndex(s => /aegis_add_group_member\(\$1, \$2, \$3\)/.test(s))
    expect(params[i]).toEqual([GROUP, PERSON, ACTOR])
  })

  it('of a dynamic group come from its rules, not by hand', async () => {
    groupRow = dynamic
    const res = await memberRoutes('people').POST(req('POST', { person_id: PERSON }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(400)
    expect(writes()).toEqual([])
  })

  it('are refused in the old body shape (user_id / contact_id)', async () => {
    groupRow = assigned
    const res = await memberRoutes('people').POST(req('POST', { user_id: PERSON }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(400)
  })
})

describe('rules', () => {
  it('may test only the rule fields', async () => {
    groupRow = dynamic
    const res = await ruleRoutes('people').POST(req('POST', { field: 'erased_by', operator: 'is_empty' }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(400)
    expect(writes()).toEqual([])
  })

  it('use core field names and lower-case logic', async () => {
    groupRow = dynamic
    const res = await ruleRoutes('people').POST(req('POST', { field_name: 'department_id', operator: 'equals', value: 'x' }), ctx, p({ id: GROUP }))
    expect(res.status).toBe(400)
    const upd = await itemRoutes('people').PATCH(req('PATCH', { rule_logic: 'AND' }), ctx, p({ id: GROUP }))
    expect(upd.status).toBe(400)
  })
})

describe('the group list', () => {
  // Postgres refuses a constant in ORDER BY ("non-integer constant"), which
  // once made GET /api/v1/asset-groups answer 500 every time.
  it('orders by columns only, for both kinds', async () => {
    for (const kind of ['people', 'asset'] as const) {
      sql.length = 0
      await listRoutes(kind).GET(req('GET'), ctx)
      const list = sql.find(s => /ORDER BY/.test(s))!
      const order = list.slice(list.indexOf('ORDER BY') + 8)
      expect(order, kind).not.toMatch(/\(\s*(true|false|\d+)\s*\)|\btrue\b/)
      expect(order, kind).toMatch(/lower\(g\.name\)/)
    }
  })
})
