import { beforeEach, describe, expect, it, vi } from 'vitest'

const { query } = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('./db', () => ({ pool: { query } }))
vi.mock('@/lib/db', () => ({ pool: { query } }))

import { createFulfillmentTicket } from './fulfillment'

const ORG = '00000000-0000-4000-8000-000000000001'
const APP = '11111111-1111-4111-8111-111111111111'
const OWNER_USER = '22222222-2222-4222-8222-222222222222'
const ITEM_OWNER = '55555555-5555-4555-8555-555555555555'

/**
 * Answers the queries createFulfillmentTicket makes. `appOwner` is what the
 * application_owner link resolves to (migration 109); null for no owner.
 */
function database(opts: { itemOwner?: string | null; appOwner: string | null }) {
  query.mockImplementation(async (sqlArg: unknown) => {
    const sql = String((sqlArg as { text?: string })?.text ?? sqlArg)
    if (sql.includes('FROM service_requests sr')) {
      return {
        rows: [{
          id: 'sr-1', request_number: 7, requester_id: null, form_responses: {}, justification: null,
          catalog_item_id: 'ci-1', item_name: 'Slack access', auto_category: null, fulfillment_instructions: null,
          application_id: APP, item_owner_id: opts.itemOwner ?? null, requester_name: 'Pat', requester_email: null,
        }],
      }
    }
    if (sql.includes("il.role = 'application_owner'")) {
      return { rows: opts.appOwner ? [{ id: opts.appOwner }] : [] }
    }
    if (sql.includes('INSERT INTO tickets')) return { rows: [{ id: 'ticket-1', ticket_number: 1 }] }
    return { rows: [] }
  })
}

function assignedTo(): unknown {
  const insert = query.mock.calls.find(c => String(c[0]).includes('INSERT INTO tickets'))
  return (insert![1] as unknown[])[7]
}

beforeEach(() => query.mockReset())

describe('createFulfillmentTicket routing', () => {
  it('assigns the request to the application owner\'s user account', async () => {
    database({ appOwner: OWNER_USER })
    expect(await createFulfillmentTicket('sr-1', ORG)).toBe('ticket-1')
    expect(assignedTo()).toBe(OWNER_USER)
    const lookup = query.mock.calls.find(c => String(c[0]).includes("il.role = 'application_owner'"))!
    expect(lookup[1]).toEqual([ORG, APP])
  })

  it('prefers the catalog item\'s own owner, as before', async () => {
    database({ itemOwner: ITEM_OWNER, appOwner: OWNER_USER })
    await createFulfillmentTicket('sr-1', ORG)
    expect(assignedTo()).toBe(ITEM_OWNER)
    expect(query.mock.calls.some(c => String(c[0]).includes('application_owner'))).toBe(false)
  })

  it('leaves the ticket unassigned when the application has no owner', async () => {
    database({ appOwner: null })
    await createFulfillmentTicket('sr-1', ORG)
    expect(assignedTo()).toBeNull()
  })

  it('no longer reads applications.owner_id', async () => {
    database({ appOwner: OWNER_USER })
    await createFulfillmentTicket('sr-1', ORG)
    expect(query.mock.calls.some(c => /owner_id\s+FROM applications/i.test(String(c[0])))).toBe(false)
  })
})
