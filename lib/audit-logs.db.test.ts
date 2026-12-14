/**
 * The audit log on core's audit_logs, against a real database built the way
 * a fresh install builds it (core SQL, then database/init.sql). Runs only when
 * AEGIS_TEST_DATABASE_URL is set (the CI database job). Everything runs in one
 * transaction that is rolled back; code that opens its own transaction
 * (commitCascade, writeTicketUpdate) gets a savepoint inside it.
 *
 *   - rows land in audit_logs with the right actor for a session, a personal
 *     key (api_key), and a vendor or MTP pairing key (provider, core 0.5.0);
 *   - a cascade revocation is one transaction: its child rows are linked to
 *     the cascade (aegis_audit_cascades), the queue row names the parent, and
 *     a failure leaves no audit row, no link and no revoked key;
 *   - the Activity Log reads names with core's read-time functions (an erased
 *     person reads "Deleted user", with no email, also behind a personal key),
 *     shows the provider behind a provider row, lists the changed fields and
 *     filters by actor_type;
 *   - the chain verifies after the writes;
 *   - feature choices are core feature_flags rows.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import pg from 'pg'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

const h = vi.hoisted(() => ({ db: null as unknown as pg.Client }))

// The module pool is the test's one connection. BEGIN / COMMIT / ROLLBACK of
// a "pooled" client become a savepoint, so the code's own transaction
// boundary is real and the test's outer transaction still rolls it all back.
vi.mock('./db', () => {
  const run = (sql: string, params?: unknown[]) => h.db.query(sql, params as unknown[])
  return {
    pool: {
      query: run,
      connect: async () => ({
        query: (sql: string, params?: unknown[]) => {
          const s = sql.trim().toUpperCase()
          if (s === 'BEGIN') return run('SAVEPOINT code_tx')
          if (s === 'COMMIT') return run('RELEASE SAVEPOINT code_tx')
          if (s === 'ROLLBACK') return run('ROLLBACK TO SAVEPOINT code_tx').then(() => run('RELEASE SAVEPOINT code_tx'))
          return run(sql, params)
        },
        release: () => {},
      }),
    },
    query: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows,
    queryOne: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows[0] ?? null,
  }
})

import { apiAuditActor, logAuditOnClient } from './audit'
import { commitCascade } from './cascade-revoke'
import { writeTicketUpdate } from './mtp-write'
import { fetchActivity, sinceDays } from './activity-log'
import { verifyAuditChain } from './audit-chain'
import { featureChoices, isFeatureOn, setFeature } from './feature-flags'

suite('audit_logs (database)', () => {
  let db: pg.Client
  let orgId: string
  const people: Record<string, { person: string; account: string; email: string }> = {}
  let n = 0

  async function person(first: string) {
    const email = `${first.toLowerCase()}@audit-logs.test`
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, last_name, email) VALUES ($1, 'staff', $2, 'Test', $3) RETURNING id`,
      [orgId, first, email],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [orgId, p.rows[0].id, email],
    )
    people[first] = { person: p.rows[0].id, account: a.rows[0].id, email }
    return people[first]
  }

  async function key(type: 'personal' | 'vendor' | 'mtp_pairing' | 'service', name: string, accountId: string | null = null) {
    n += 1
    const r = await db.query(
      `INSERT INTO api_keys (organization_id, name, key_type, account_id, key_prefix, key_hash)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [orgId, name, type, accountId, `aegis_al${n}`, `audit-logs-test-hash-${n}`],
    )
    return r.rows[0].id as string
  }

  const auditRow = async (id: string) => (await db.query(`SELECT * FROM audit_logs WHERE id = $1`, [id])).rows[0]

  async function attempt<T>(fn: () => Promise<T>): Promise<T> {
    await db.query('SAVEPOINT attempt')
    try {
      return await fn()
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT attempt')
    }
  }

  beforeAll(async () => {
    db = new pg.Client({ connectionString: url })
    await db.connect()
    h.db = db
    await db.query('BEGIN')
    const org = await db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('Audit logs test', now()) RETURNING id`)
    orgId = org.rows[0].id
    await person('Ada')
    await person('Pat')
    await person('Mia')
  })

  afterAll(async () => {
    await db?.query('ROLLBACK').catch(() => {})
    await db?.end()
  })

  it('a session row names the account', async () => {
    const id = await logAuditOnClient(db, {
      orgId, actor: apiAuditActor({ userId: people.Ada.account, authMethod: 'session' }),
      action: 'ticket.update', actionCategory: 'update', entityType: 'ticket', entityId: 'T-1',
      actorIp: '198.51.100.7',
    })
    const r = await auditRow(id)
    expect(r).toMatchObject({ actor_type: 'account', actor_id: people.Ada.account, actor_email: people.Ada.email, outcome: 'success' })
    expect(r.actor_ip).toBe('198.51.100.7')
  })

  it('a personal key row names the key and stores no email; the owner is read at read time', async () => {
    const k = await key('personal', 'Pat laptop', people.Pat.account)
    const id = await logAuditOnClient(db, {
      orgId,
      actor: apiAuditActor({ userId: people.Pat.account, authMethod: 'aegis_bearer', keyId: k, keyType: 'personal', keyOwnerUserId: people.Pat.account }),
      action: 'ticket.create', actionCategory: 'create', entityType: 'ticket',
    })
    const r = await auditRow(id)
    expect(r).toMatchObject({ actor_type: 'api_key', actor_id: k, actor_email: null })
    expect(r.changes_after._audit).toEqual({ key_type: 'personal' })
    const read = (await fetchActivity(orgId, { actor_id: k }, 10))[0]
    expect(read).toMatchObject({ actor_type: 'api_key', actor_name: 'Pat Test', actor_email: null, provider_name: null })
  })

  it('a vendor key row is a provider row: the key, with the asserted person and ticket', async () => {
    const k = await key('vendor', 'Printer vendor')
    const id = await logAuditOnClient(db, {
      orgId,
      actor: apiAuditActor(
        { userId: people.Ada.account, authMethod: 'aegis_bearer', keyId: k, keyType: 'vendor', keyOwnerUserId: null },
        new Headers({ 'x-aegis-acting-user-email': 'dana@vendor.test', 'x-aegis-action-ticket': 'VND-7' }),
      ),
      action: 'ticket.create', actionCategory: 'create', entityType: 'ticket',
    })
    const r = await auditRow(id)
    expect(r).toMatchObject({ actor_type: 'provider', actor_id: k, actor_email: 'dana@vendor.test' })
    expect(r.changes_after._audit).toEqual({ key_type: 'vendor', action_ticket: 'VND-7' })
  })

  it('an MTP pairing key write is audited in its transaction as a provider row, naming the key and the MSP person', async () => {
    const k = await key('mtp_pairing', 'Acme MSP')
    const t = await db.query(`INSERT INTO tickets (organization_id, subject, description) VALUES ($1, 'Printer', 'Jammed') RETURNING id`, [orgId])
    const result = await writeTicketUpdate(t.rows[0].id, {
      orgId, pairingKeyId: k, actorEmail: people.Mia.email, actorTicketRef: 'MTP-99', actorIp: '203.0.113.4',
    }, { comment: { body: 'On it', isInternal: true } })
    expect(result.ok).toBe(true)
    const r = (await db.query(
      `SELECT * FROM audit_logs WHERE action = 'mtp.ticket.write' AND target_id = $1`, [t.rows[0].id],
    )).rows
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ actor_type: 'provider', actor_id: k, actor_email: people.Mia.email })
    // The provider's person is recorded as reported (the email), never looked up by name.
    expect(r[0].changes_after._audit).toEqual({ key_type: 'mtp_pairing', action_ticket: 'MTP-99' })
  })

  async function cascadeFixture() {
    const pairing = await key('mtp_pairing', 'Cascade MSP')
    const child = await key('service', 'MSP tech key')
    await db.query(`INSERT INTO aegis_api_key_details (api_key_id, parent_key_id) VALUES ($1, $2)`, [child, pairing])
    const tech = await person(`Tech${n}`)
    await db.query(
      `INSERT INTO aegis_account_details (account_id, user_origin, msp_pairing_key_id) VALUES ($1, 'msp_provisioned', $2)`,
      [tech.account, pairing],
    )
    const q = await db.query(
      `INSERT INTO cascade_revocation_queue (pairing_key_id, organization_id, actor_user_id, reason)
       VALUES ($1, $2, $3, 'offboarded') RETURNING id`,
      [pairing, orgId, people.Ada.account],
    )
    return { pairing, child, tech, queueId: q.rows[0].id as string }
  }

  it('a cascade revocation links each child audit row to the cascade, in one transaction', async () => {
    const f = await cascadeFixture()
    const result = await commitCascade({ queueId: f.queueId })
    const queue = (await db.query(`SELECT state, cascade_audit_id FROM cascade_revocation_queue WHERE id = $1`, [f.queueId])).rows[0]
    expect(queue.state).toBe('committed')
    expect(queue.cascade_audit_id).toBe(result.cascade_audit_id)

    const parent = await auditRow(queue.cascade_audit_id)
    expect(parent).toMatchObject({ action: 'api_key.revoke_cascade', actor_type: 'account', actor_id: people.Ada.account, target_id: f.pairing })

    const children = (await db.query(
      `SELECT a.action, a.target_id, a.actor_id FROM aegis_audit_cascades c JOIN audit_logs a ON a.id = c.audit_log_id
        WHERE c.cascade_id = $1 ORDER BY a.chain_seq`,
      [f.queueId],
    )).rows
    expect(children).toEqual([
      { action: 'api_key.cascade_revoke', target_id: f.child, actor_id: people.Ada.account },
      { action: 'account.suspend', target_id: f.tech.account, actor_id: people.Ada.account },
    ])
    // The parent precedes its children on the chain.
    const seqs = (await db.query(
      `SELECT a.chain_seq FROM aegis_audit_cascades c JOIN audit_logs a ON a.id = c.audit_log_id WHERE c.cascade_id = $1`,
      [f.queueId],
    )).rows.map(r => Number(r.chain_seq))
    expect(Math.min(...seqs)).toBeGreaterThan(Number(parent.chain_seq))
  })

  it('a cascade that fails part-way leaves no audit row, no link and no revoked key', async () => {
    const f = await cascadeFixture()
    const before = Number((await db.query(`SELECT count(*) FROM audit_logs WHERE organization_id = $1`, [orgId])).rows[0].count)
    await attempt(async () => {
      // Suspending the accounts ends their sessions (core), after the parent
      // row and the key revocations: fail it there.
      await db.query(`CREATE FUNCTION pg_temp.al_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'simulated'; END $$`)
      await db.query(`CREATE TRIGGER al_fail BEFORE UPDATE ON auth_sessions FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.al_fail()`)
      await expect(commitCascade({ queueId: f.queueId })).rejects.toThrow(/simulated/)
      const after = Number((await db.query(`SELECT count(*) FROM audit_logs WHERE organization_id = $1`, [orgId])).rows[0].count)
      expect(after).toBe(before)
      expect((await db.query(`SELECT count(*)::int AS n FROM aegis_audit_cascades WHERE cascade_id = $1`, [f.queueId])).rows[0].n).toBe(0)
      expect((await db.query(`SELECT revoked_at FROM api_keys WHERE id = $1`, [f.pairing])).rows[0].revoked_at).toBeNull()
      expect((await db.query(`SELECT status FROM accounts WHERE id = $1`, [f.tech.account])).rows[0].status).toBe('active')
    })
  })

  it('the Activity Log reads names at read time and the provider behind a provider row', async () => {
    const k = await key('vendor', 'Copier vendor')
    await logAuditOnClient(db, {
      orgId, userId: people.Ada.account, action: 'asset.update', actionCategory: 'update',
      entityType: 'asset', entityId: 'A-1', entityName: 'Laptop',
      oldValues: { status: 'active', name: 'Laptop' }, newValues: { status: 'retired', name: 'Laptop' },
    })
    await logAuditOnClient(db, {
      orgId,
      actor: { type: 'provider', keyId: k, keyType: 'vendor', email: 'eve@copier.test', actionTicket: 'CP-1' },
      action: 'ticket.create', actionCategory: 'create', entityType: 'ticket', entityId: 'T-9',
    })
    await logAuditOnClient(db, { orgId, actor: { type: 'system' }, action: 'retention.purge', actionCategory: 'delete', entityType: 'assets' })

    const rows = await fetchActivity(orgId, { from: sinceDays(1) }, 500)
    const byAction = (a: string) => rows.find(r => r.action === a)
    expect(byAction('asset.update')).toMatchObject({
      actor_type: 'account', actor_name: 'Ada Test', actor_email: people.Ada.email,
      target_type: 'asset', target_id: 'A-1', target_name: 'Laptop', changed_fields: ['status'], outcome: 'success',
    })
    expect(rows.find(r => r.target_id === 'T-9')).toMatchObject({
      actor_type: 'provider', actor_id: k, actor_name: 'eve@copier.test', actor_email: 'eve@copier.test',
      provider_name: 'Copier vendor', changed_fields: null,
    })
    expect(byAction('retention.purge')).toMatchObject({ actor_type: 'system', actor_name: 'System', actor_email: null })
    // Core's reply shape: chain_seq a number, the hashes present.
    expect(typeof byAction('asset.update')!.chain_seq).toBe('number')
    expect(byAction('asset.update')!.record_hash).toBeTruthy()

    // The actor_type filter: provider rows only.
    const providers = await fetchActivity(orgId, { actor_type: 'provider' }, 500)
    expect(providers.length).toBeGreaterThan(0)
    expect(providers.every(r => r.actor_type === 'provider')).toBe(true)
    expect(providers.some(r => r.target_id === 'T-9')).toBe(true)
  })

  it('the history of an erased person reads "Deleted user", without their email', async () => {
    const gone = await person('Gone')
    await logAuditOnClient(db, { orgId, userId: gone.account, action: 'kb_article.update', actionCategory: 'update', entityType: 'kb_article' })
    const goneKey = await key('personal', 'Gone laptop', gone.account)
    await logAuditOnClient(db, {
      orgId, actor: { type: 'api_key', keyId: goneKey, keyType: 'personal' },
      action: 'ticket.create', actionCategory: 'create', entityType: 'ticket', entityId: 'T-GONE',
    })
    // Blank the person as erase_person does (the erasure itself is covered by
    // database/tests/person-erasure); the audit row keeps actor_email.
    await db.query(`UPDATE people SET deleted_at = now(), first_name = NULL, last_name = NULL, email = NULL, erased_at = now() WHERE id = $1`, [gone.person])
    const row = (await fetchActivity(orgId, { from: sinceDays(1) }, 500)).find(r => r.action === 'kb_article.update')
    expect(row).toMatchObject({ actor_type: 'account', actor_name: 'Deleted user', actor_email: null })
    // Behind their personal key too: no email of theirs was stored in the row.
    const keyRow = (await fetchActivity(orgId, { target_id: 'T-GONE' }, 10))[0]
    expect(keyRow).toMatchObject({ actor_type: 'api_key', actor_name: 'Deleted user', actor_email: null })
  })

  it('the chain verifies after the writes', async () => {
    const check = await verifyAuditChain()
    expect(check.ok).toBe(true)
    expect(check.checked_rows).toBeGreaterThan(5)
    expect(check.first_break_id).toBeNull()
  })

  it('audit_logs refuses UPDATE and DELETE from the application', async () => {
    const id = await logAuditOnClient(db, { orgId, userId: people.Ada.account, action: 'ticket.view', actionCategory: 'view', entityType: 'ticket' })
    await attempt(async () => {
      await expect(db.query(`UPDATE audit_logs SET action = 'ticket.edit' WHERE id = $1`, [id])).rejects.toThrow(/append-only/)
    })
    await attempt(async () => {
      await expect(db.query(`DELETE FROM audit_logs WHERE id = $1`, [id])).rejects.toThrow(/append-only/)
    })
  })

  it('feature choices are core feature_flags rows; no choice means the default', async () => {
    expect(await isFeatureOn(orgId, 'ai_chat')).toBe(false)
    await setFeature(orgId, 'ai_chat', true, people.Ada.account)
    expect(await isFeatureOn(orgId, 'ai_chat')).toBe(true)
    const row = (await db.query(`SELECT is_enabled, updated_by FROM feature_flags WHERE organization_id = $1 AND feature_key = 'ai_chat'`, [orgId])).rows[0]
    expect(row).toEqual({ is_enabled: true, updated_by: people.Ada.account })
    await setFeature(orgId, 'ai_chat', false, people.Pat.account)
    expect((await featureChoices(orgId)).get('ai_chat')).toBe(false)
    await expect(setFeature(orgId, 'not_a_feature', true, people.Ada.account)).rejects.toThrow(/Unknown feature/)
    expect(await isFeatureOn(orgId, 'not_a_feature')).toBe(false)
  })
})
