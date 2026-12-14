/**
 * The permission matrix against the running handlers: every /api/v1 handler
 * called as every caller kind in lib/access-matrix.ts (each starting role, a
 * guest, signed out, API keys by type with and without the scope and the
 * action headers, and the probe callers: roles holding a single permission,
 * a team role and an all-tickets role holding none, keys holding a single
 * scope or all but one), against a real database built the way a fresh
 * install builds it. Each call must allow or refuse as expected() in
 * lib/access-matrix.ts says.
 *
 * Runs only when AEGIS_TEST_DATABASE_URL is set (the CI database job). One
 * transaction, rolled back at the end; each call runs inside a savepoint that
 * is rolled back after it, so a call that writes or fails leaves nothing for
 * the next. The fixtures are representative, not complete: one ticket raised
 * by the member and assigned to the technician, one article, a random id
 * elsewhere. "Allowed" means past the guard with an answer below 500 (200,
 * 400, 404 for a missing item); a 5xx or a thrown error fails the cell.
 * Business results are other tests' work.
 *
 * Set ACCESS_MATRIX_REPORT to a file path to have every mismatch appended
 * there in full (the assertion output shortens long lists).
 *
 * Nothing leaves the process: storage, mail, queues and telemetry are faked,
 * and fetch answers 503.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { appendFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { NextRequest } from 'next/server'
import pg from 'pg'

const h = vi.hoisted(() => {
  /**
   * The module with its outside calls replaced: `fakes` by name, and with
   * `quiet` every other function too (resolving to null).
   */
  function faked<T extends Record<string, unknown>>(mod: T, fakes: Record<string, unknown>, quiet = false): T {
    const out: Record<string, unknown> = { ...mod }
    for (const [name, value] of Object.entries(mod)) {
      if (quiet && typeof value === 'function') out[name] = async () => null
    }
    return { ...out, ...fakes } as T
  }
  return {
    faked,
    db: null as unknown as import('pg').Client,
    orgId: '',
    viewer: null as null | { account: string; email: string; sessionId?: string },
    accounts: new Map<string, string>(),
    /** True while a handler call is in its savepoint; stray queries after it are dropped. */
    open: false,
    savepoint: 0,
  }
})

vi.mock('@/lib/db', () => {
  const run = async (sql: string, params?: unknown[]) => {
    if (!h.open) return { rows: [], rowCount: 0 }
    return h.db.query(sql, params as unknown[])
  }
  const client = () => {
    const name = `route_tx_${++h.savepoint}`
    return {
      query: (sql: string, params?: unknown[]) => {
        const s = sql.trim().toUpperCase()
        if (s === 'BEGIN') return run(`SAVEPOINT ${name}`)
        if (s === 'COMMIT') return run(`RELEASE SAVEPOINT ${name}`)
        if (s === 'ROLLBACK') return run(`ROLLBACK TO SAVEPOINT ${name}`)
        return run(sql, params)
      },
      release: () => {},
    }
  }
  return {
    pool: { query: run, connect: async () => client() },
    query: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows,
    queryOne: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows[0] ?? null,
  }
})
// The viewer's session, and auth.api.getSession wrapped as lib/auth.ts wraps
// it (the real withoutRecoverySessions): the emergency account's session
// reads as nobody, except to the recovery routes.
vi.mock('@/lib/auth', async () => {
  const { withoutRecoverySessions } = await import('@/lib/recovery')
  const raw = async (_opts?: unknown) =>
    h.viewer
      ? { user: { id: h.viewer.account, email: h.viewer.email, name: 'Matrix' }, session: { id: h.viewer.sessionId ?? 's', userId: h.viewer.account } }
      : null
  const session = withoutRecoverySessions(raw, () => h.db)
  const api = new Proxy({ getSession: session } as Record<string, unknown>, {
    get: (target, prop: string) =>
      prop in target ? target[prop] : async () => { throw new Error(`auth.api.${prop} is stubbed`) },
  })
  // signup-status reads only the organization's sign-up setting.
  return { auth: { api }, getSessionIncludingRecovery: raw, getSignupStatus: async () => ({ state: 'closed', allowedDomains: [] }) }
})
vi.mock('@/lib/org', () => ({
  getOrgId: async () => h.orgId,
  getUserId: async (email: string) => {
    const id = h.accounts.get(email.toLowerCase())
    if (!id) throw new Error('no account')
    return id
  },
  getAuthContext: async () => {
    // As lib/org.ts: through auth.api.getSession, so the emergency account is nobody.
    const { auth } = await import('@/lib/auth')
    const session = await auth.api.getSession({ headers: new Headers() })
    return session ? { session, userId: session.user.id, orgId: h.orgId } : null
  },
}))
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false, set: () => {}, delete: () => {} }),
}))
vi.mock('@/lib/api-auth', async (orig) => ({ ...(await orig<typeof import('@/lib/api-auth')>()), logApiKeyCall: () => {} }))
vi.mock('@/lib/api-keys', async (orig) => ({ ...(await orig<typeof import('@/lib/api-keys')>()), recordApiKeyUsage: async () => {} }))
vi.mock('@/lib/audit', async (orig) => ({ ...(await orig<typeof import('@/lib/audit')>()), logAudit: () => {}, logAuthEvent: () => {} }))
vi.mock('@/lib/rate-limit', () => ({ createFixedWindowLimiter: () => ({ hit: () => true, size: () => 0 }) }))
vi.mock('@/lib/storage', async (orig) => h.faked(await orig(), {
  uploadFile: async () => undefined,
  downloadFile: async () => ({ body: new Blob(['file']).stream(), contentType: 'text/plain', contentLength: 4 }),
  deleteFile: async () => undefined,
  getPresignedUrl: async () => 'https://storage.example/file',
  fileExists: async () => true,
}))
vi.mock('@/lib/queue', async (orig) => h.faked(await orig(), {
  getQueue: async () => ({ send: async () => 'job', insert: async () => undefined, getQueueSize: async () => 0 }),
  queueEmbeddingJob: async () => null,
  queueBulkEmbedding: async () => ({ queued: 0 }),
}))
vi.mock('@/lib/triage-worker', async (orig) => h.faked(await orig(), {}, true))
vi.mock('@/lib/email-queue', async (orig) => h.faked(await orig(), {}, true))
vi.mock('@/lib/embeddings', async (orig) => h.faked(await orig(), {}, true))
vi.mock('@/lib/telemetry', async (orig) => {
  const mod = await orig<typeof import('@/lib/telemetry')>()
  const sends = Object.fromEntries(Object.keys(mod).filter(k => k.startsWith('send')).map(k => [k, async () => undefined]))
  return h.faked(mod, sends)
})
vi.mock('@/lib/docling', async (orig) => h.faked(await orig(), {
  isDoclingAvailable: async () => false,
}))
// setup/status opens its own pool: give it the test's database.
vi.mock('pg', async (orig) => {
  const mod = await orig<typeof import('pg')>()
  class Pool {
    query(sql: string, params?: unknown[]) {
      return h.open ? h.db.query(sql, params as unknown[]) : Promise.resolve({ rows: [], rowCount: 0 })
    }
    on() { return this }
    async end() {}
  }
  return { ...mod, Pool, default: { ...mod.default, Pool } }
})
// No call leaves the machine: an AI provider or other outside service is unreachable.
vi.stubGlobal('fetch', async () => new Response('unreachable in the access matrix test', { status: 503 }))

import { createStartingRoles, grantBootstrapOwner, grantSignupDefaultRole, saveRolePermissions, setAccountRoles } from '@/lib/role-store'
import { hashApiKey } from '@/lib/api-keys'
import { ALL_SCOPES, CALLERS, FIXTURE_TICKET, expected, handlers, type Caller, type Outcome, type Rule } from '@/lib/access-matrix'

/** The scopes stored on a key caller's row. */
function scopesOf(c: Extract<Caller, { kind: 'key' }>): string[] {
  const s = c.scopes
  if (s === 'all') return [...ALL_SCOPES]
  if (s === 'none') return []
  if ('only' in s) return [s.only]
  return ALL_SCOPES.filter(x => x !== s.allBut)
}

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

const ROOT = join(__dirname, '..', '..', '..')
const API = join(ROOT, 'app', 'api')
const ANY_ID = '0a0a0a0a-0000-4000-8000-00000000abcd'
const ACTOR_HEADERS = { 'x-aegis-acting-user-email': 'tech@msp.example', 'x-aegis-action-ticket': 'MTP-1' }
const CALL_TIMEOUT_MS = 20_000
/**
 * Bodies for handlers that check the body before the ticket: with an empty
 * body a caller who cannot see the ticket would get 400, not the 404 the
 * matrix checks.
 */
const BODIES: Record<string, unknown> = {
  'v1/tickets/[id]/replies POST': { content: 'matrix' },
  'v1/tickets/[id]/links DELETE': { targetType: 'asset', targetId: '0a0a0a0a-0000-4000-8000-00000000abcd' },
}

/** Upload handlers read a form, not JSON. */
const FORMS = new Set(['v1/media POST', 'v1/tickets/[id]/attachments POST'])

/**
 * Handlers that answer 502 or 503 on purpose when an outside service is
 * unavailable, which it always is here: past the guard, so allowed. Any
 * other 5xx, and a thrown error, fails the cell.
 */
const UNAVAILABLE_OK: Record<string, string> = {
  'v1/kb/import POST': 'the document converter is not configured',
  'v1/settings/email/egress-ip GET': 'the address lookup service cannot be reached',
}

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return routeFiles(full)
    return name === 'route.ts' ? [full] : []
  })
}
const fileOf = new Map(routeFiles(join(API, 'v1')).map(f => [relative(API, f).split(sep).slice(0, -1).join('/'), f]))

suite('the permission matrix, against the handlers (database)', () => {
  const fixtures = { ticket: '', article: '', task: '', attachment: '' }
  const sessions = new Map<string, { account: string; email: string; sessionId?: string }>()
  const keys = new Map<string, string>()

  /** The route's dynamic segments filled with fixtures. */
  function fill(route: string): { path: string; params: Record<string, string | string[]> } {
    const params: Record<string, string | string[]> = {}
    const path = route
      .split('/')
      .map(seg => {
        const m = seg.match(/^\[(\.\.\.)?(\w+)\]$/)
        if (!m) return seg
        const name = m[2]
        let value: string
        if (name === 'id' && route.startsWith('v1/tickets/[id]')) value = fixtures.ticket
        else if (name === 'id' && route.startsWith('v1/mtp/tickets/[id]')) value = fixtures.ticket
        else if (name === 'id' && route.startsWith('v1/kb/articles/[id]')) value = fixtures.article
        else if (name === 'taskId') value = fixtures.task
        else if (name === 'attachmentId' && route.startsWith('v1/tickets/[id]')) value = fixtures.attachment
        else if (name === 'slug') value = 'matrix-no-such-article'
        else if (name === 'type') value = 'asset'
        else if (name === 'key' && m[1]) {
          params[name] = ['public', 'matrix.png']
          return 'public/matrix.png'
        } else if (name === 'key') value = 'support_chat'
        else if (name === 'feature_key') value = 'matrix_feature'
        else if (name === 'entityType') value = 'tickets'
        else value = ANY_ID
        params[name] = value
        return value
      })
      .join('/')
    return { path, params }
  }

  function bodyOf(route: string, method: string): string | undefined {
    const body = BODIES[`${route} ${method}`]
    if (body !== undefined) return JSON.stringify(body)
    return method === 'GET' || method === 'DELETE' ? undefined : '{}'
  }
  function upload(): FormData {
    const f = new FormData()
    f.set('file', new File(['matrix'], 'matrix.png', { type: 'image/png' }))
    return f
  }

  async function call(route: string, method: string, caller: Caller): Promise<number | string> {
    const mod = await import(/* @vite-ignore */ fileOf.get(route)!)
    const handler = mod[method] as (req: NextRequest, ctx: unknown) => Promise<Response>
    const { path, params } = fill(route)
    const form = FORMS.has(`${route} ${method}`)
    const headers: Record<string, string> = { 'user-agent': 'vitest', 'x-real-ip': '127.0.0.1' }
    if (!form) headers['content-type'] = 'application/json'
    h.viewer = null
    if (caller.kind === 'session') h.viewer = sessions.get(caller.id)!
    if (caller.kind === 'key') {
      headers.authorization = `Bearer ${keys.get(caller.id)}`
      if (caller.actorHeaders) Object.assign(headers, ACTOR_HEADERS)
    }
    const req = new NextRequest(`https://aegis.example/api/${path}`, {
      method,
      headers,
      body: form ? upload() : bodyOf(route, method),
    })
    await h.db.query('SAVEPOINT matrix_call')
    h.open = true
    let status: number | string
    try {
      const res = await Promise.race([
        handler(req, { params: Promise.resolve(params) }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), CALL_TIMEOUT_MS)),
      ])
      status = res.status
    } catch (err) {
      status = `threw: ${(err as Error).message.slice(0, 80)}`
    } finally {
      // Let fire-and-forget queries issued with the response land in the savepoint.
      for (let i = 0; i < 3; i++) await new Promise(r => setImmediate(r))
      h.open = false
      h.viewer = null
      // Roll back, then release: a savepoint kept after ROLLBACK TO would nest
      // the next one inside it, and thousands of nested ones exhaust the lock table.
      await h.db.query('ROLLBACK TO SAVEPOINT matrix_call')
      await h.db.query('RELEASE SAVEPOINT matrix_call')
    }
    return status
  }

  /** Does the status match the expected outcome? */
  function matches(want: Outcome, status: number | string, rule: Rule, hiddenMatters: boolean, key: string): boolean {
    // A crash is a failure, never an allow: past the guard, a handler answers.
    if (typeof status !== 'number') return false
    if (status >= 500 && !(want === 'allow' && (status === 502 || status === 503) && key in UNAVAILABLE_OK)) return false
    switch (want) {
      case 'deny': return status === 401 || status === 403
      case 'hidden': return status === 404
      case 'headers': return status === 412
      case 'closed': return status === 409
      case 'allow':
        if (status === 401 || status === 403 || status === 412) return false
        if (status === 404 && hiddenMatters) return false
        if (status === 409 && rule.kind === 'setup') return false
        return true
    }
  }

  async function account(name: string, type: 'staff' | 'contact') {
    const email = `${name}@matrix.test`
    const p = await h.db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, $2, $3, $4) RETURNING id`,
      [h.orgId, type, name, email],
    )
    const a = await h.db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [h.orgId, p.rows[0].id, email],
    )
    h.accounts.set(email, a.rows[0].id)
    return { account: a.rows[0].id as string, email }
  }

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    const org = await h.db.query(
      `INSERT INTO organizations (name, setup_completed_at) VALUES ('Access matrix test', now()) RETURNING id`,
    )
    h.orgId = org.rows[0].id
    await createStartingRoles(h.db, h.orgId, null)
    const roleId = async (name: string) =>
      (await h.db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [h.orgId, name])).rows[0].id as string

    // One session per starting role (the owner is the bootstrap owner), and
    // one per probe role, made here with exactly its permissions.
    const owner = await account('owner', 'staff')
    await grantBootstrapOwner(h.db, h.orgId, owner.account)
    sessions.set('owner', owner)
    for (const c of CALLERS) {
      if (c.kind !== 'session' || c.id === 'owner') continue
      if (c.recovery) {
        // The emergency account: two-factor on, the recovery role from the
        // owner, and a live session completed with its code.
        const acc = await account('recovery', 'staff')
        await h.db.query(`UPDATE accounts SET two_factor_enabled = true WHERE id = $1`, [acc.account])
        await h.db.query(
          `INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, core_recovery_role($2), $3)`,
          [acc.account, h.orgId, owner.account],
        )
        const s = await h.db.query(
          `INSERT INTO auth_sessions (id, account_id, token, expires_at, product, client_kind, sign_in_method, second_factor)
           VALUES (gen_random_uuid()::text, $1, 'matrix-recovery', now() + interval '1 day', 'aegis', 'web', 'credential', 'totp')
           RETURNING id`,
          [acc.account],
        )
        sessions.set(c.id, { ...acc, sessionId: s.rows[0].id })
        continue
      }
      const acc = await account(c.id.toLowerCase().replace(/[^a-z0-9]+/g, '-'), c.guest ? 'contact' : 'staff')
      if (c.guest) await grantSignupDefaultRole(h.db, acc.account)
      else {
        if (c.custom) {
          const made = await h.db.query(
            `INSERT INTO roles (organization_id, name, description, is_built_in) VALUES ($1, $2, 'access matrix probe', false) RETURNING id`,
            [h.orgId, c.role],
          )
          await saveRolePermissions(h.db, made.rows[0].id, { permissions: c.custom.permissions, ticket_access: c.custom.ticketAccess })
        }
        await setAccountRoles(h.db, acc.account, [await roleId(c.role)], owner.account)
      }
      sessions.set(c.id, acc)
    }

    // The ticket (lib/access-matrix.ts FIXTURE_TICKET): raised by the member,
    // assigned to the technician.
    const status = await h.db.query(
      `INSERT INTO ticket_statuses (organization_id, name, is_default) VALUES ($1, 'New', true) RETURNING id`,
      [h.orgId],
    )
    const t = await h.db.query(
      `INSERT INTO tickets (organization_id, ticket_number, subject, status_id, created_by, assigned_to)
       VALUES ($1, 910001, 'Matrix ticket', $2, $3, $4) RETURNING id`,
      [h.orgId, status.rows[0].id, sessions.get(FIXTURE_TICKET.raisedBy)!.account, sessions.get(FIXTURE_TICKET.assignedTo)!.account],
    )
    fixtures.ticket = t.rows[0].id
    const task = await h.db.query(
      `INSERT INTO ticket_tasks (ticket_id, organization_id, title) VALUES ($1, $2, 'Matrix task') RETURNING id`,
      [fixtures.ticket, h.orgId],
    )
    fixtures.task = task.rows[0].id
    const file = await h.db.query(
      `INSERT INTO ticket_attachments (ticket_id, filename, file_path, mime_type, file_size, uploaded_by)
       VALUES ($1, 'matrix.txt', 'tickets/matrix.txt', 'text/plain', 4, $2) RETURNING id`,
      [fixtures.ticket, owner.account],
    )
    fixtures.attachment = file.rows[0].id
    // AI draft reply answers staff only while its feature is on.
    await h.db.query(
      `INSERT INTO feature_flags (organization_id, feature_key, is_enabled) VALUES ($1, 'ai_draft_reply', true)`,
      [h.orgId],
    )
    const a = await h.db.query(
      `INSERT INTO kb_articles (organization_id, title, slug, content, visibility, status, author_id)
       VALUES ($1, 'Matrix article', 'matrix-article', '<p>x</p>', 'internal', 'draft', $2) RETURNING id`,
      [h.orgId, owner.account],
    )
    fixtures.article = a.rows[0].id

    // One key per key caller. A pairing key is paired, or not yet paired
    // inside its pairing window (the handshake takes it), or not paired with
    // its window closed (caller.pairing).
    let n = 0
    for (const c of CALLERS) {
      if (c.kind !== 'key') continue
      const raw = `aegis_matrix${++n}_${'0'.repeat(28)}${n.toString().padStart(4, '0')}`
      const accountId = c.keyType === 'personal' ? sessions.get(c.ownerRole!)!.account : null
      await h.db.query(
        `INSERT INTO api_keys (organization_id, name, key_type, account_id, key_prefix, key_hash, scopes, created_by,
                               pairing_window_expires_at, paired_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
                 CASE WHEN $3 = 'mtp_pairing' THEN now() + CASE WHEN $9 = 'expired' THEN interval '-1 hour' ELSE interval '1 hour' END END,
                 CASE WHEN $9 = 'paired' THEN now() END)`,
        [h.orgId, c.label, c.keyType, accountId, raw.slice(0, 12), hashApiKey(raw), scopesOf(c), owner.account, c.pairing ?? null],
      )
      keys.set(c.id, raw)
    }
  }, 60_000)

  afterAll(async () => {
    await h.db?.query('ROLLBACK').catch(() => {})
    await h.db?.end()
  })

  it('has a handler file for every route in the matrix', () => {
    const missing = handlers().map(x => x.route).filter(r => !fileOf.has(r))
    expect([...new Set(missing)]).toEqual([])
  })

  for (const { key, route, method, rule } of handlers()) {
    it(key, async () => {
      const hiddenMatters = rule.kind === 'ticket' || CALLERS.some(c => expected(route, rule, c) === 'hidden')
      const wrong: string[] = []
      for (const caller of CALLERS) {
        const want = expected(route, rule, caller)
        const status = await call(route, method, caller)
        if (!matches(want, status, rule, hiddenMatters, key)) wrong.push(`${caller.id}: expected ${want}, got ${status}`)
      }
      if (wrong.length && process.env.ACCESS_MATRIX_REPORT) {
        appendFileSync(process.env.ACCESS_MATRIX_REPORT, `${key}\n${wrong.map(w => `  ${w}`).join('\n')}\n`)
      }
      expect(wrong).toEqual([])
    }, 120_000)
  }
})
