/**
 * PATCH /api/portal/contacts/[id]: the manager is checked by the database
 * (aegis_check_reports_to) in the same transaction, before people.reports_to_id
 * is written, and its refusal is a 400 with its message. Preferred name and
 * pronouns are accepted with their length limits; is_vip goes to
 * aegis_person_details.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const ORG = '00000000-0000-4000-8000-000000000001'
const EVE = '30000000-0000-4000-8000-000000000001'
const BOSS = '30000000-0000-4000-8000-000000000002'

type Call = { sql: string; params: unknown[] }
let calls: Call[] = []
let refuseManager: Error | null = null

const client = {
  query: vi.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params })
    if (/SELECT person_type FROM people/.test(sql)) return { rows: [{ person_type: 'staff' }] }
    if (/aegis_check_reports_to/.test(sql) && refuseManager) throw refuseManager
    if (/FROM people p/.test(sql)) return { rows: [{ id: EVE, first_name: 'Eve', last_name: 'Emp' }] }
    return { rows: [] }
  }),
  release: vi.fn(),
}

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn(), connect: async () => client } }))
vi.mock('@/lib/access', () => ({ requireStaff: async () => null }))
vi.mock('@/lib/org', () => ({ getAuthContext: async () => ({ userId: 'acct-1', orgId: ORG }) }))
vi.mock('@/lib/permissions', () => ({ hasPermission: async () => true }))
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => null }))
vi.mock('@/lib/services', () => ({ releaseSeatsAtOffboarding: async () => [], releasedSeatsMessage: () => '' }))

const { PATCH } = await import('./route')

const patch = (body: unknown) =>
  PATCH(
    new NextRequest(`http://x/api/portal/contacts/${EVE}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: EVE }) },
  )

const order = () => calls.map(c => c.sql.trim().split(/\s+/).slice(0, 3).join(' '))

beforeEach(() => {
  calls = []
  refuseManager = null
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('contact update', () => {
  it('checks the manager in the transaction, before the write', async () => {
    const res = await patch({ reports_to_id: BOSS })
    expect(res.status).toBe(200)
    const check = calls.findIndex(c => /aegis_check_reports_to/.test(c.sql))
    const update = calls.findIndex(c => /^\s*UPDATE people/.test(c.sql))
    expect(calls[check].params).toEqual([EVE, ORG, BOSS])
    expect(check).toBeGreaterThan(calls.findIndex(c => c.sql === 'BEGIN'))
    expect(update).toBeGreaterThan(check)
    expect(calls[update].sql).toMatch(/reports_to_id = \$1/)
    expect(order()).toContain('COMMIT')
  })

  it("answers the database's refusal as a 400 and writes nothing", async () => {
    refuseManager = Object.assign(new Error('That person reports to this one, so they cannot be their manager'), {
      code: '23514', constraint: 'people_reports_to_check',
    })
    const res = await patch({ reports_to_id: BOSS })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('That person reports to this one, so they cannot be their manager')
    expect(calls.some(c => /^\s*UPDATE people/.test(c.sql))).toBe(false)
    expect(order()).toContain('ROLLBACK')
  })

  it('does not check a manager that is not being changed', async () => {
    await patch({ first_name: 'Evie' })
    expect(calls.some(c => /aegis_check_reports_to/.test(c.sql))).toBe(false)
  })

  it('writes preferred name, pronouns and the old field names to their columns', async () => {
    const res = await patch({ preferred_name: 'Evie', pronouns: 'she/her', phone: '123', mobile: '456' })
    expect(res.status).toBe(200)
    const update = calls.find(c => /^\s*UPDATE people/.test(c.sql))!
    expect(update.sql).toMatch(/preferred_name = \$1, pronouns = \$2, work_phone = \$3, mobile_phone = \$4/)
    expect(update.params.slice(0, 4)).toEqual(['Evie', 'she/her', '123', '456'])
  })

  it('refuses a preferred name over 100 or pronouns over 40 characters', async () => {
    expect((await patch({ preferred_name: 'x'.repeat(101) })).status).toBe(400)
    expect((await patch({ pronouns: 'x'.repeat(41) })).status).toBe(400)
  })

  it('upserts is_vip into aegis_person_details', async () => {
    await patch({ is_vip: true })
    const upsert = calls.find(c => /INSERT INTO aegis_person_details/.test(c.sql))!
    expect(upsert.sql).toMatch(/ON CONFLICT \(person_id\) DO UPDATE SET is_vip = EXCLUDED\.is_vip/)
    expect(upsert.params).toEqual([EVE, true])
  })
})
