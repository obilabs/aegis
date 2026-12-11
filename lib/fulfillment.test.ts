import { beforeEach, describe, expect, it, vi } from 'vitest'

const { query } = vi.hoisted(() => ({ query: vi.fn() }))
vi.mock('./db', () => ({ pool: { query } }))
vi.mock('@/lib/db', () => ({ pool: { query } }))

import { createFulfillmentTicket } from './fulfillment'

const ORG = '00000000-0000-4000-8000-000000000001'
const APP = '11111111-1111-4111-8111-111111111111'
const OWNER_USER = '22222222-2222-4222-8222-222222222222'

/**
 * Answers the queries createFulfillmentTicket makes. The request row carries
 * the routing columns (lib/request-routing.ts): the service's request
 * handling (who fulfils) and the owner it resolves to.
 */
function database(opts: { handling: string | null; owner: string | null }) {
  query.mockImplementation(async (sqlArg: unknown) => {
    const sql = String((sqlArg as { text?: string })?.text ?? sqlArg)
    if (sql.includes('FROM service_requests sr')) {
      return {
        rows: [{
          id: 'sr-1', request_number: 7, requester_id: 'c-1', form_responses: {}, justification: null,
          catalog_item_id: 'ci-1', item_name: 'Slack access', auto_category: null, fulfillment_instructions: null,
          application_id: APP, requester_name: 'Pat', requester_email: null,
          rr_handling: opts.handling, rr_application_name: 'Slack',
          rr_owner_user_id: opts.owner, rr_owner_name: opts.owner ? 'Olive' : null,
          rr_owner_source: opts.owner ? 'application' : null,
        }],
      }
    }
    if (sql.includes('INSERT INTO tickets')) return { rows: [{ id: 'ticket-1', ticket_number: 1 }] }
    return { rows: [] }
  })
}

function insertParams(): unknown[] {
  return query.mock.calls.find(c => String(c[0]).includes('INSERT INTO tickets'))![1] as unknown[]
}

beforeEach(() => query.mockReset())

describe('createFulfillmentTicket routing', () => {
  it('sends the ticket to the IT queue by default (it_fulfils)', async () => {
    database({ handling: 'it_fulfils', owner: OWNER_USER })
    expect(await createFulfillmentTicket('sr-1', ORG)).toBe('ticket-1')
    expect(insertParams()[7]).toBeNull()
  })

  it('sends it to the IT queue when the service has no handling (no application)', async () => {
    database({ handling: null, owner: OWNER_USER })
    await createFulfillmentTicket('sr-1', ORG)
    expect(insertParams()[7]).toBeNull()
  })

  it('assigns it to the owner for owner_fulfils', async () => {
    database({ handling: 'owner_fulfils', owner: OWNER_USER })
    await createFulfillmentTicket('sr-1', ORG)
    expect(insertParams()[7]).toBe(OWNER_USER)
  })

  it('leaves it unassigned for owner_fulfils when there is no owner', async () => {
    database({ handling: 'owner_fulfils', owner: null })
    await createFulfillmentTicket('sr-1', ORG)
    expect(insertParams()[7]).toBeNull()
  })

  it('files the ticket under the requester\'s contact and reads no owner column', async () => {
    database({ handling: null, owner: null })
    await createFulfillmentTicket('sr-1', ORG)
    expect(insertParams()[6]).toBe('c-1')
    expect(query.mock.calls.some(c => /\bowner_id\b/.test(String(c[0])))).toBe(false)
  })
})
