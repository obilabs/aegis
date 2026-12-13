/**
 * Ticket access "team" sees at least what "own" sees.
 *
 * Fails if a team-access role loses tickets an own-access role keeps: a
 * ticket whose contact is the caller's own person (raised for them, by email
 * or by IT), not only tickets they created or are assigned.
 */
import { describe, expect, it, vi } from 'vitest'

let access = 'team'
vi.mock('./db', () => ({
  queryOne: vi.fn(async () => ({ permissions: { permissions: ['tickets:read'], ticket_access: access } })),
  query: vi.fn(async () => []),
}))

const { getTicketAccessFilter } = await import('./permissions')

const ACCOUNT = '11111111-1111-4111-8111-111111111111'

describe('getTicketAccessFilter', () => {
  it("own: created by the account, or the account's person is the contact", async () => {
    access = 'own'
    const f = await getTicketAccessFilter(ACCOUNT + '-own', 'org', 't', 2)
    expect(f.clause).toMatch(/t\.created_by = \$2/)
    expect(f.clause).toMatch(/t\.contact_id = \(SELECT person_id FROM accounts WHERE id = \$2\)/)
  })

  it("team: everything own sees, plus assigned to them or a teammate", async () => {
    access = 'team'
    const f = await getTicketAccessFilter(ACCOUNT + '-team', 'org', 't', 2)
    expect(f.params).toEqual([ACCOUNT + '-team'])
    expect(f.clause).toMatch(/t\.created_by = \$2/)
    expect(f.clause).toMatch(/t\.contact_id = \(SELECT person_id FROM accounts WHERE id = \$2\)/)
    expect(f.clause).toMatch(/t\.assigned_to = \$2/)
    expect(f.clause).toMatch(/team_members/)
  })

  it('all: no filter', async () => {
    access = 'all'
    const f = await getTicketAccessFilter(ACCOUNT + '-all', 'org', 't', 2)
    expect(f.clause).toBe('')
  })
})
