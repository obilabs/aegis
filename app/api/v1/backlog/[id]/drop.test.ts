/**
 * Dropping a backlog item: the state is 'dropped' (there is no 'aborted'),
 * and it needs a reason. A refusal changes nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { errorReply } from '@obilabs/core'

const sql: string[] = []
vi.mock('@/lib/db', () => ({
  pool: {
    query: vi.fn(async (q: string, values: unknown[]) => {
      sql.push(q)
      return { rows: [{ id: 'b1', status: values[0] }], rowCount: 1 }
    }),
  },
}))
vi.mock('@/lib/org', () => ({
  getAuthContext: vi.fn(async () => ({ session: { user: { email: 'a@x.test' } }, userId: 'u1', orgId: 'o1' })),
}))
vi.mock('@/lib/permissions', () => ({ hasTriage: vi.fn(async () => true) }))

import { PATCH } from './route'

function patch(body: unknown) {
  return PATCH(
    new NextRequest('https://aegis.example/api/v1/backlog/b1', { method: 'PATCH', body: JSON.stringify(body) }),
    { params: Promise.resolve({ id: 'b1' }) },
  )
}

beforeEach(() => { sql.length = 0 })

describe('PATCH /api/v1/backlog/[id] status dropped', () => {
  it('refuses to drop without a reason', async () => {
    for (const body of [{ status: 'dropped' }, { status: 'dropped', drop_reason: '   ' }]) {
      const res = await patch(body)
      expect(res.status).toBe(400)
      expect(errorReply.safeParse(await res.json()).success).toBe(true)
    }
    expect(sql).toEqual([])
  })

  it('refuses the old word', async () => {
    const res = await patch({ status: 'aborted', abort_reason: 'duplicate' })
    expect(res.status).toBe(400)
    expect(sql).toEqual([])
  })

  it('drops with a reason, recording who and when', async () => {
    const res = await patch({ status: 'dropped', drop_reason: 'duplicate', drop_notes: 'see #12' })
    expect(res.status).toBe(200)
    expect(sql[0]).toMatch(/drop_reason = \$2, drop_notes = \$3, dropped_by = \$4, dropped_at = NOW\(\)/)
  })
})
