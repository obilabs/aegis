/**
 * /api/v1/setup/status says "setup required" only when there really is no
 * account, never because the database could not be read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { errorReply } from '@obilabs/core'

let behaviour: 'users' | 'empty' | 'no-table' | 'down' = 'users'

vi.mock('pg', () => ({
  Pool: class {
    async query(sql: string) {
      if (behaviour === 'down') throw Object.assign(new Error('the database system is in recovery mode'), { code: '57P03' })
      if (behaviour === 'no-table') throw Object.assign(new Error('relation "accounts" does not exist'), { code: '42P01' })
      if (/FROM accounts/.test(sql)) return { rows: [{ count: behaviour === 'empty' ? '0' : '3' }] }
      return { rows: [{ count: '1' }] }
    }
  },
}))
vi.mock('@/lib/first-run-token', () => ({ ensureSetupToken: () => {} }))

const { GET } = await import('./route')

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('GET /api/v1/setup/status', () => {
  it('an installed system is not in setup', async () => {
    behaviour = 'users'
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ setupRequired: false, wizardRequired: false, userCount: 3 })
  })

  it('no accounts yet: setup required', async () => {
    behaviour = 'empty'
    expect((await (await GET()).json()).data).toMatchObject({ setupRequired: true })
  })

  it('a brand-new database without the tables: setup required', async () => {
    behaviour = 'no-table'
    const res = await GET()
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ setupRequired: true })
  })

  it('a database that cannot be read answers 503, not "setup required"', async () => {
    behaviour = 'down'
    const res = await GET()
    expect(res.status).toBe(503)
    const body = await res.json()
    expect(body.data).toBeUndefined()
    expect(errorReply.parse(body).error.code).toBe('unavailable')
  })
})
