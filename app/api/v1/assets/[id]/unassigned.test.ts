/**
 * An asset with nobody assigned has no "Assigned To" name.
 *
 * CONCAT(first, ' ', last) of a missing contact is ' ', which the asset page
 * treated as a name: it showed an empty "Assigned To" linking to
 * /portal/contacts/null. The route returns NULL instead, and the page also
 * checks contact_id.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NextRequest } from 'next/server'

const sqls: string[] = []
vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string) => {
      sqls.push(sql)
      return { rows: /FROM assets a/.test(sql) ? [{ id: 'a1', contact_id: null, contact_name: null }] : [] }
    },
  },
}))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: async () => ({ user: { id: 'u1' } }) } } }))
vi.mock('@/lib/access', () => ({ requireStaff: async () => ({ userId: 'u1', orgId: 'org' }) }))
vi.mock('@/lib/org', () => ({ getOrgId: async () => 'org', getAuthContext: async () => ({ userId: 'u1' }) }))
vi.mock('@/lib/permissions', () => ({ getUserPermissions: async () => ({}) }))
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => null }))
vi.mock('@/lib/services', () => ({ releaseDeviceSeatsOfAssets: async () => [], releasedDeviceSeatsMessage: () => '' }))

const { GET } = await import('./route')

describe('asset detail with nobody assigned', () => {
  it('returns no contact name rather than a blank one', async () => {
    const res = await GET(new NextRequest('http://x/api/v1/assets/a1'), { params: Promise.resolve({ id: 'a1' }) })
    expect(res.status).toBe(200)
    const select = sqls.find((s) => /FROM assets a/.test(s))!
    expect(select).toMatch(/NULLIF\(TRIM\(CONCAT\(c\.first_name, ' ', c\.last_name\)\), ''\) as contact_name/)
    expect(select).not.toMatch(/^\s*CONCAT\(c\.first_name, ' ', c\.last_name\) as contact_name/m)
  })

  it('the page shows Assigned To only when a contact is assigned', () => {
    const page = readFileSync(join(__dirname, '../../../../portal/assets/[id]/page.tsx'), 'utf8')
    expect(page).toMatch(/\{asset\.contact_id && asset\.contact_name && \(/)
  })
})
