/**
 * getEscalationContext reads no table that does not exist. Fails if it goes
 * back to querying for ticket_queue_transitions (no such table: a probe per
 * polled ticket, then SQL against a missing relation).
 */
import { describe, expect, it, vi } from 'vitest'

const query = vi.fn()
vi.mock('@/lib/db', () => ({ pool: { query }, query, queryOne: query }))

describe('getEscalationContext', () => {
  it('answers null without a database query', async () => {
    const { getEscalationContext } = await import('./queue-transitions')
    expect(await getEscalationContext('30000000-0000-4000-8000-000000000001')).toBeNull()
    expect(query).not.toHaveBeenCalled()
  })
})
