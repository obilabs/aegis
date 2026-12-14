/**
 * GET /api/v1/audit-logs serves core's audit_logs.list: rows strict-parse
 * with parseCoreReply (actor_name, provider_name and changed_fields read at
 * read time by core's functions), the query is core's auditLogQuery with the
 * actor_type filter, and refusals are core's error shape. The export reads
 * the same rows. Provider actions are ordinary audit_logs rows (actor_type
 * 'provider'); there is no second table and no UNION.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { errorReply, parseCoreReply } from '@obilabs/core'

const ORG = '00000000-0000-4000-8000-000000000001'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const KEY = '30000000-0000-4000-8000-000000000001'

const state = {
  allowed: true,
  calls: [] as Array<{ sql: string; params: unknown[] }>,
}

const providerRow = {
  id: '60000000-0000-4000-8000-000000000001',
  actor_type: 'provider', actor_id: KEY,
  actor_name: 'tech@msp.test', actor_email: 'tech@msp.test', actor_ip: '203.0.113.4',
  provider_name: 'Acme MSP',
  action: 'mtp.ticket.write', action_category: 'update',
  target_type: 'ticket', target_id: 'T-1', target_name: null,
  changes_before: { status: 'open' }, changes_after: { status: 'closed', _audit: { key_type: 'mtp_pairing', action_ticket: 'MTP-1' } },
  changed_fields: ['status'],
  outcome: 'success', created_at: new Date('2026-12-14T09:00:00Z'),
  chain_seq: '42', previous_hash: 'a'.repeat(64), record_hash: 'b'.repeat(64),
}

vi.mock('@/lib/access', async () => {
  const { guardRefusal } = await import('@/lib/api-reply')
  return {
    requirePermission: vi.fn(async () =>
      state.allowed ? { userId: ADMIN, orgId: ORG } : guardRefusal(403, 'forbidden', 'Requires the audit:read permission')),
  }
})
vi.mock('@/lib/audit', () => ({ logAudit: vi.fn(), getClientIp: () => null }))
vi.mock('@/lib/db', () => {
  const run = async (sql: string, params: unknown[] = []) => {
    state.calls.push({ sql, params })
    if (/FROM audit_logs/.test(sql)) return { rows: [{ ...providerRow }], rowCount: 1 }
    return { rows: [], rowCount: 0 }
  }
  return { pool: { query: vi.fn(run) } }
})

const list = await import('./route')
const exportRoute = await import('./export/route')
const req = (path: string) => new NextRequest(`https://aegis.example/api/v1/${path}`)

beforeEach(() => {
  state.allowed = true
  state.calls = []
})

describe('audit_logs.list', () => {
  it('replies in core auditLog shape, names from the core read-time functions', async () => {
    const res = await list.GET(req('audit-logs?limit=50'))
    expect(res.status).toBe(200)
    const body = parseCoreReply('audit_logs.list', await res.json())
    expect(body.data[0]).toMatchObject({ actor_type: 'provider', actor_id: KEY, provider_name: 'Acme MSP', chain_seq: 42 })
    const sql = state.calls[0].sql
    for (const fn of ['audit_log_actor_name(a)', 'audit_log_actor_email(a)', 'audit_log_provider_name(a)', 'audit_log_changed_fields(a)']) {
      expect(sql).toContain(fn)
    }
    // Fails if the provider table or the UNION comes back.
    expect(sql).not.toMatch(/provider_action_log|UNION/i)
  })

  it('takes the actor_type filter and the other core filters as parameters', async () => {
    const from = '2026-12-01T00:00:00Z'
    const res = await list.GET(req(`audit-logs?actor_type=provider&from=${from}&outcome=success`))
    expect(res.status).toBe(200)
    const { sql, params } = state.calls[0]
    expect(sql).toMatch(/a\.actor_type = \$\d/)
    expect(params).toEqual(expect.arrayContaining([ORG, from, 'provider', 'success']))
  })

  it('refuses a query outside core auditLogQuery (the old days=, an unknown actor type)', async () => {
    for (const q of ['audit-logs?days=7', 'audit-logs?actor_type=provider_user']) {
      const res = await list.GET(req(q))
      expect(res.status).toBe(400)
      errorReply.parse(await res.json())
    }
    expect(state.calls).toHaveLength(0)
  })

  it('without audit:read is a 403 in the error shape', async () => {
    state.allowed = false
    const res = await list.GET(req('audit-logs'))
    expect(res.status).toBe(403)
    errorReply.parse(await res.json())
  })
})

describe('the export', () => {
  it('is the same rows as CSV, with the provider name; actor_type filters it', async () => {
    const res = await exportRoute.GET(req('audit-logs/export?days=30&actor_type=provider'))
    expect(res.status).toBe(200)
    const csv = await res.text()
    expect(csv.split('\r\n')[1]).toContain('provider,tech@msp.test,tech@msp.test,Acme MSP,mtp.ticket.write')
    expect(state.calls[0].params).toContain('provider')
    const bad = await exportRoute.GET(req('audit-logs/export?actor_type=nobody'))
    expect(bad.status).toBe(400)
    expect(bad).toBeInstanceOf(NextResponse)
  })
})
