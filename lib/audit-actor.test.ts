/**
 * Who an audit row names (core audit_logs actor_type / actor_id / actor_email).
 *
 *  - a session: the account;
 *  - a personal key: the key, with its owner as the person;
 *  - a vendor or MTP pairing key: the key, with the person the caller named in
 *    X-Aegis-Acting-User-Email and the X-Aegis-Action-Ticket;
 *  - the system: nobody.
 *
 * Names are never stored: the Activity Log reads them from the directory
 * (lib/activity-log.ts), so a row written inside a transaction
 * (logAuditOnClient) names the person exactly as logAudit() does.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn() } }))

const { apiAuditActor, auditInsertParams, logAuditOnClient, AUDIT_INSERT_SQL } = await import('@/lib/audit')

const ORG = '00000000-0000-4000-8000-000000000001'
const ACCOUNT = '00000000-0000-4000-8000-000000000002'
const KEY = '00000000-0000-4000-8000-000000000003'
const OWNER = '00000000-0000-4000-8000-000000000004'

const base = { orgId: ORG, action: 'ticket.create' as const, actionCategory: 'create' as const, entityType: 'ticket' }

/** The named parameters of AUDIT_INSERT_SQL. */
function row(params: unknown[]) {
  const [org, kind, keyId, lookupAccount, email, ip, action, , targetType, , , before, after, outcome] = params
  return {
    org, kind, keyId, lookupAccount, email, ip, action, targetType, before,
    after: after ? JSON.parse(after as string) : null, outcome,
  }
}

function headers(h: Record<string, string>) {
  return new Headers(h)
}

describe('audit actor', () => {
  it('writes to core audit_logs, never the retired audit_log, and leaves the chain to the database', () => { // vocabulary-allow: the retired name, quoted to refuse it
    expect(AUDIT_INSERT_SQL).toMatch(/INSERT INTO audit_logs \(/)
    for (const col of ['chain_seq', 'hash_version', 'previous_hash', 'record_hash', 'actor_name', 'changed_fields']) {
      expect(AUDIT_INSERT_SQL).not.toContain(col)
    }
    expect(AUDIT_INSERT_SQL).toContain("WHEN $2::text = 'api_key' THEN 'api_key'")
  })

  it('a session is the account', () => {
    const actor = apiAuditActor({ userId: ACCOUNT, authMethod: 'session' })
    expect(actor).toEqual({ type: 'account', accountId: ACCOUNT })
    const r = row(auditInsertParams({ ...base, actor }))
    expect(r).toMatchObject({ kind: 'account', keyId: null, lookupAccount: ACCOUNT, email: null, after: null })
  })

  it('userId alone means the account (the 50 portal call sites)', () => {
    const r = row(auditInsertParams({ ...base, userId: ACCOUNT, actorEmail: 'sam@example.test' }))
    expect(r).toMatchObject({ kind: 'account', lookupAccount: ACCOUNT, email: 'sam@example.test' })
  })

  it('a personal key is the key, with its owner as the person', () => {
    const actor = apiAuditActor(
      { userId: OWNER, authMethod: 'aegis_bearer', keyId: KEY, keyType: 'personal', keyOwnerUserId: OWNER },
      headers({ 'x-aegis-acting-user-email': 'ignored@else.test' }),
    )
    const r = row(auditInsertParams({ ...base, actor, newValues: { subject: 'x' } }))
    expect(r.kind).toBe('api_key')
    expect(r.keyId).toBe(KEY)
    // The owner's email is looked up from the owner's account; a header is never trusted for a personal key.
    expect(r.lookupAccount).toBe(OWNER)
    expect(r.email).toBeNull()
    expect(r.after).toEqual({ subject: 'x', _audit: { key_type: 'personal', acting_account_id: OWNER } })
  })

  it('a vendor key is the key, with the asserted person and action ticket', () => {
    const actor = apiAuditActor(
      { userId: ACCOUNT, authMethod: 'aegis_bearer', keyId: KEY, keyType: 'vendor', keyOwnerUserId: null },
      headers({ 'x-aegis-acting-user-email': 'dana@vendor.test', 'x-aegis-action-ticket': 'VND-42' }),
    )
    const r = row(auditInsertParams({ ...base, actor }))
    expect(r).toMatchObject({ kind: 'api_key', keyId: KEY, lookupAccount: null, email: 'dana@vendor.test' })
    expect(r.after).toEqual({ _audit: { key_type: 'vendor', action_ticket: 'VND-42' } })
  })

  it('an MTP pairing key is the key, with the asserted MSP person and action ticket', () => {
    const actor = apiAuditActor(
      { userId: ACCOUNT, authMethod: 'aegis_bearer', keyId: KEY, keyType: 'mtp_pairing', keyOwnerUserId: null },
      headers({ 'x-aegis-acting-user-email': 'tech@msp.test', 'x-aegis-action-ticket': 'MTP-1' }),
    )
    const r = row(auditInsertParams({ ...base, actor }))
    expect(r).toMatchObject({ kind: 'api_key', keyId: KEY, email: 'tech@msp.test' })
    expect(r.after._audit).toEqual({ key_type: 'mtp_pairing', action_ticket: 'MTP-1' })
  })

  it('a service key is the key and names no person', () => {
    const actor = apiAuditActor({ userId: ACCOUNT, authMethod: 'aegis_bearer', keyId: KEY, keyType: 'service' })
    const r = row(auditInsertParams({ ...base, actor }))
    expect(r).toMatchObject({ kind: 'api_key', keyId: KEY, lookupAccount: null, email: null })
  })

  it('the system names nobody', () => {
    const r = row(auditInsertParams({ ...base, actor: { type: 'system' }, actorEmail: 'x@y.test' }))
    expect(r).toMatchObject({ kind: 'system', keyId: null, lookupAccount: null, email: null })
  })

  it('a failure is outcome failure with the message in changes_after._audit.error', () => {
    const r = row(auditInsertParams({ ...base, userId: ACCOUNT, success: false, errorMessage: 'bad code', newValues: { method: 'otp' } }))
    expect(r.outcome).toBe('failure')
    expect(r.after).toEqual({ method: 'otp', _audit: { error: 'bad code' } })
  })

  it('logAuditOnClient writes on the given client and returns the row id', async () => {
    const calls: { sql: string; params: unknown[] }[] = []
    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params })
        return { rowCount: 1, rows: [{ id: 'audit-1' }] }
      },
    }
    const id = await logAuditOnClient(client, { ...base, userId: ACCOUNT, actorEmail: 'sam@example.test' })
    expect(id).toBe('audit-1')
    expect(calls).toHaveLength(1)
    expect(calls[0].sql).toBe(AUDIT_INSERT_SQL)
    expect(row(calls[0].params)).toMatchObject({ kind: 'account', lookupAccount: ACCOUNT, email: 'sam@example.test' })
  })

  it('logAuditOnClient throws when no row was written', async () => {
    const client = { query: async () => ({ rowCount: 0, rows: [] }) }
    await expect(logAuditOnClient(client, { ...base, userId: ACCOUNT })).rejects.toThrow(/was not written/)
  })
})
