/**
 * The emergency (recovery) account on @obilabs/core 0.8.0, end to end
 * against a real database through Better Auth's own handler and the route
 * handlers: an owner prepares it, its holder turns on two-factor, an owner
 * makes it the emergency account; it signs in only with password and code
 * (the session records the code); every route but its three powers sees
 * nobody signed in; each power works on the session; every recovery row
 * emails every owner and admin once; owners see the status, the
 * recommendations and the activity, and remove or replace it.
 *
 * Builds a database of its own like lib/sign-in.db.test.ts. Runs only when
 * AEGIS_TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { applyCoreSql } from '@obilabs/core/db'
import { totpFromUri } from './test-totp'

// The email queue as the real one behaves: a job id, or null when it could
// not queue (it never throws). `fail` makes the next n calls fail; `throws`
// makes them throw instead.
const mail = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; subject: string; text?: string; relatedId?: string }>,
  configured: true,
  fail: 0,
  throws: false,
}))
vi.mock('@/lib/email-queue', () => ({
  queueEmail: async (job: { to: string; subject: string; text?: string; relatedId?: string }) => {
    if (mail.fail > 0) {
      mail.fail--
      if (mail.throws) throw new Error('queue down')
      return null
    }
    mail.sent.push(job)
    return 'job'
  },
}))
vi.mock('@/lib/email-settings', async () => ({
  ...(await vi.importActual<object>('@/lib/email-settings')),
  isEmailConfigured: async () => mail.configured,
}))

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

const ORIGIN = 'http://localhost:3000'
const SECRET = randomBytes(24).toString('hex')
const PASSWORD = 'correct horse battery'
const GLASS = 'break@glass.test'

suite('the emergency account on core 0.8.0 (database, Better Auth handler)', () => {
  const dbName = `aegis_recovery_${Math.random().toString(36).slice(2, 8)}`
  let admin: pg.Client
  let db: pg.Client
  let auth: typeof import('./auth').auth
  let getSessionIncludingRecovery: typeof import('./auth').getSessionIncludingRecovery
  let orgId: string
  const ids: Record<string, string> = {}
  let totpUri = ''
  let glassCookie = ''

  async function call(path: string, init: { method?: string; body?: unknown; cookie?: string; ip?: string } = {}) {
    const headers = new Headers({ origin: ORIGIN, 'x-forwarded-for': init.ip ?? '192.0.2.10', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/130.0' })
    if (init.cookie) headers.set('cookie', init.cookie)
    if (init.body !== undefined) headers.set('content-type', 'application/json')
    const res = await auth.handler(new Request(`${ORIGIN}/api/auth${path}`, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    }))
    const text = await res.text()
    let json: any = null
    try { json = JSON.parse(text) } catch { /* not JSON */ }
    return { status: res.status, json, headers: res.headers }
  }
  /** Every cookie a reply set, as a Cookie header. */
  const cookies = (headers: Headers) => headers.getSetCookie().map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ')
  const sessionCookie = (headers: Headers) => headers.getSetCookie().find(x => x.startsWith('better-auth.session_token='))?.split(';')[0] ?? ''

  async function route(mod: string, method: string, path: string, cookie: string, body?: unknown, params?: Record<string, string>, extra: Record<string, string> = {}) {
    const m = await import(/* @vite-ignore */ mod)
    const req = new Request(`${ORIGIN}${path}`, {
      method,
      headers: { cookie, origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.99', ...extra },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const res: Response = await m[method](req, { params: Promise.resolve(params ?? {}) })
    const text = await res.text()
    return { status: res.status, json: text ? JSON.parse(text) : null }
  }

  async function account(name: string, email: string, opts: { ageDays?: number } = {}) {
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [orgId, name, email],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, name, status, email_verified, created_at)
       VALUES ($1, $2, $3, $4, 'active', true, now() - make_interval(days => $5)) RETURNING id`,
      [orgId, p.rows[0].id, email, name, opts.ageDays ?? 3],
    )
    const id = a.rows[0].id as string
    const { hashPassword } = await import('./password')
    await db.query(
      `INSERT INTO auth_accounts (account_id, provider_id, provider_account_id, password) VALUES ($1, 'credential', $3, $2)`,
      [id, await hashPassword(PASSWORD), id],
    )
    ids[name] = id
    return id
  }
  const live = async (accountId: string) =>
    (await db.query(`SELECT count(*)::int AS n FROM auth_sessions WHERE account_id = $1 AND ended_at IS NULL`, [accountId])).rows[0].n as number
  const roleId = async (name: string) =>
    (await db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [orgId, name])).rows[0].id as string
  const signIn = (email: string, ip = '192.0.2.10') => call('/sign-in/email', { body: { email, password: PASSWORD }, ip })
  const ownerCookie = async () => sessionCookie((await signIn('olive@recovery.test', '192.0.2.11')).headers)

  /** Password, then the code: the emergency account's whole sign-in. */
  async function glassSignIn(opts: { trustDevice?: boolean; cookie?: string } = {}) {
    const first = await call('/sign-in/email', { body: { email: GLASS, password: PASSWORD }, ip: '192.0.2.50', cookie: opts.cookie })
    expect(first.json?.twoFactorRedirect).toBe(true)
    const second = await call('/two-factor/verify-totp', {
      body: { code: totpFromUri(totpUri), trustDevice: opts.trustDevice ?? false },
      cookie: [opts.cookie, cookies(first.headers)].filter(Boolean).join('; '),
      ip: '192.0.2.50',
    })
    expect(second.status).toBe(200)
    return { cookie: sessionCookie(second.headers), all: cookies(second.headers) }
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: url })
    await admin.connect()
    await admin.query(`CREATE DATABASE ${dbName}`)
    const target = new URL(url!)
    target.pathname = `/${dbName}`
    db = new pg.Client({ connectionString: target.toString() })
    await db.connect()
    await db.query('CREATE EXTENSION IF NOT EXISTS vector')
    await applyCoreSql(db)
    const init = readFileSync(join(__dirname, '..', 'database', 'init.sql'), 'utf8')
      .split('\n').filter(l => !l.startsWith('\\')).join('\n')
    await db.query(init)
    await db.query('RESET search_path')

    process.env.DATABASE_URL = target.toString()
    process.env.BETTER_AUTH_SECRET = SECRET
    process.env.BETTER_AUTH_URL = ORIGIN
    process.env.ALLOW_REGISTRATION = 'true'
    const mod = await import('./auth')
    auth = mod.auth
    getSessionIncludingRecovery = mod.getSessionIncludingRecovery

    const { grantBootstrapOwner, syncBuiltInRoles } = await import('./role-store')
    orgId = (await db.query(
      `INSERT INTO organizations (name, setup_completed_at) VALUES ('Recovery test', now()) RETURNING id`,
    )).rows[0].id
    await syncBuiltInRoles(db, orgId)
    await account('olive', 'olive@recovery.test')
    await grantBootstrapOwner(db, orgId, ids.olive)
    // Admins since before any recovery sign-in, and more than a day old.
    for (const name of ['adam', 'ada']) {
      await account(name, `${name}@recovery.test`)
      await db.query(`INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, $2, $3)`, [ids[name], await roleId('admin'), ids.olive])
    }
    await account('mia', 'mia@recovery.test')
    await db.query(`INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, $2, $3)`, [ids.mia, await roleId('member'), ids.olive])
  }, 120_000)

  afterAll(async () => {
    await db?.end().catch(() => {})
    await (await import('./db')).pool.end().catch(() => {})
    await admin?.end().catch(() => {})
  })

  it('the recovery role holds no permission, and the role pickers never grant it', async () => {
    const perms = await db.query(`SELECT count(*)::int AS n FROM role_permissions WHERE role_id = $1`, [await roleId('recovery')])
    expect(perms.rows[0].n).toBe(0)
    const { setAccountRoles } = await import('./role-store')
    await expect(setAccountRoles(db, ids.mia, [await roleId('recovery')], ids.olive)).rejects.toThrow(/emergency/i)
  })

  it('with no emergency account, the recommendations say so', async () => {
    const res = await route('@/app/api/v1/security-recommendations/route', 'GET', '/api/v1/security-recommendations', await ownerCookie())
    expect(res.status).toBe(200)
    expect(res.json.data.map((r: { code: string }) => r.code)).toContain('no_recovery_account')
    const status = await route('@/app/api/v1/recovery/route', 'GET', '/api/v1/recovery', await ownerCookie())
    expect(status.json.data).toBeNull()
  })

  it('an owner prepares it; its holder sets a password and turns on two-factor; only then does an owner make it the emergency account', async () => {
    const owner = await ownerCookie()
    const adam = sessionCookie((await signIn('adam@recovery.test', '192.0.2.12')).headers)
    // An admin is not enough.
    expect((await route('@/app/api/v1/recovery/route', 'POST', '/api/v1/recovery', adam, { email: GLASS })).status).toBe(403)
    const prepared = await route('@/app/api/v1/recovery/route', 'POST', '/api/v1/recovery', owner, { email: GLASS })
    expect(prepared.status).toBe(201)
    ids.glass = prepared.json.data.account.id
    const token = String(prepared.json.data.set_password_url).split('/').pop()!
    const set = await route('@/app/api/v1/auth/set-password/route', 'POST', '/api/v1/auth/set-password', '', { token, password: PASSWORD })
    expect(set.status).toBe(200)

    // Not yet: it has no second factor.
    expect((await route('@/app/api/v1/recovery/route', 'PUT', '/api/v1/recovery', owner, { account_id: ids.glass })).status).toBe(409)

    // The holder signs in (no role yet) and turns on two-factor.
    const s = await signIn(GLASS, '192.0.2.50')
    expect(s.status).toBe(200)
    const holder = sessionCookie(s.headers)
    const enable = await call('/two-factor/enable', { body: { password: PASSWORD }, cookie: holder })
    expect(enable.status).toBe(200)
    totpUri = enable.json.totpURI
    expect((await call('/two-factor/verify-totp', { body: { code: totpFromUri(totpUri) }, cookie: holder })).status).toBe(200)

    expect((await route('@/app/api/v1/recovery/route', 'PUT', '/api/v1/recovery', adam, { account_id: ids.glass })).status).toBe(403)
    const made = await route('@/app/api/v1/recovery/route', 'PUT', '/api/v1/recovery', owner, { account_id: ids.glass })
    expect(made.status).toBe(200)
    expect(made.json.data).toMatchObject({ account_id: ids.glass, has_second_factor: true, test_due: true, last_tested_at: null })
    // Its earlier session ended: it signs in again as the emergency account.
    expect((await call('/get-session', { cookie: holder })).json).toBeNull()
    const recs = await route('@/app/api/v1/security-recommendations/route', 'GET', '/api/v1/security-recommendations', owner)
    expect(recs.json.data.map((r: { code: string }) => r.code)).toEqual(['recovery_test_due'])
  })

  it('it signs in only with password and code, never an email code; the session records the code; a trusted device still asks', async () => {
    const otp = await call('/sign-in/email-otp', { body: { email: GLASS, otp: '123456' }, ip: '192.0.2.51' })
    const nobody = await call('/sign-in/email-otp', { body: { email: 'nobody@recovery.test', otp: '123456' }, ip: '192.0.2.52' })
    expect(otp.status).toBe(nobody.status)
    expect(otp.json).toEqual(nobody.json)

    const first = await glassSignIn({ trustDevice: true })
    const row = await db.query(
      `SELECT sign_in_method, second_factor, pending_second_factor FROM auth_sessions
        WHERE account_id = $1 AND ended_at IS NULL ORDER BY created_at DESC LIMIT 1`, [ids.glass])
    expect(row.rows[0]).toMatchObject({ sign_in_method: 'credential', second_factor: 'totp', pending_second_factor: false })
    // The device was trusted, yet the next sign-in asks for the code again.
    const trusted = first.all.split('; ').filter(c => c.startsWith('better-auth.trust_device=')).join('; ')
    expect(trusted).not.toBe('')
    const again = await glassSignIn({ cookie: trusted })
    glassCookie = again.cookie

    const status = await route('@/app/api/v1/recovery/route', 'GET', '/api/v1/recovery', await ownerCookie())
    expect(status.json.data.test_due).toBe(false)
    expect(status.json.data.last_tested_at).not.toBeNull()
  })

  it('everywhere but its powers, its session is nobody signed in', async () => {
    const headers = new Headers({ cookie: glassCookie, origin: ORIGIN })
    expect(await auth.api.getSession({ headers })).toBeNull()
    expect((await getSessionIncludingRecovery({ headers }))?.user.id).toBe(ids.glass)
    expect((await route('@/app/api/v1/permissions/route', 'GET', '/api/v1/permissions', glassCookie)).status).toBe(401)
    expect((await route('@/app/api/v1/sessions/route', 'GET', '/api/v1/sessions', glassCookie)).status).toBe(401)
    expect((await route('@/app/api/v1/accounts/route', 'GET', '/api/v1/accounts', glassCookie)).status).toBe(401)
    // Its own list: the owners and admins, never a member or itself.
    const list = await route('@/app/api/v1/recovery/accounts/route', 'GET', '/api/v1/recovery/accounts', glassCookie)
    expect(list.status).toBe(200)
    const emails = list.json.data.accounts.map((a: { email: string }) => a.email)
    expect(emails).toEqual(expect.arrayContaining(['olive@recovery.test', 'adam@recovery.test', 'ada@recovery.test']))
    expect(emails).not.toContain('mia@recovery.test')
    expect(emails).not.toContain(GLASS)
    // Nobody else reaches the powers.
    const owner = await ownerCookie()
    expect((await route('@/app/api/v1/recovery/accounts/[id]/owner/route', 'POST', `/api/v1/recovery/accounts/${ids.adam}/owner`, owner, undefined, { id: ids.adam })).status).toBe(403)
  })

  it('power 3 makes a staff admin owner while fewer than 2 owners remain', async () => {
    const grant = (id: string) =>
      route('@/app/api/v1/recovery/accounts/[id]/owner/route', 'POST', `/api/v1/recovery/accounts/${id}/owner`, glassCookie, undefined, { id })
    expect((await grant(ids.mia)).status).toBe(403)
    const ok = await grant(ids.adam)
    expect(ok.status).toBe(200)
    expect(ok.json.data).toMatchObject({ account_id: ids.adam, role_name: 'owner', granted_by: ids.glass })
    // Two owners now: no third from the emergency account.
    expect((await grant(ids.ada)).status).toBe(403)
  })

  it('power 2 moves an owner back to password or to their domain provider only; their sessions end', async () => {
    const olive = await ownerCookie()
    const password = (await db.query(`SELECT id FROM sign_in_providers WHERE organization_id = $1 AND kind = 'password'`, [orgId])).rows[0].id
    await db.query(`SELECT set_config('obilabs.core_seed', 'on', false)`)
    const google = (await db.query(
      `INSERT INTO sign_in_providers (organization_id, kind, name) VALUES ($1, 'social_google', 'Google') RETURNING id`, [orgId],
    )).rows[0].id
    await db.query(`SELECT set_config('obilabs.core_seed', 'off', false)`)
    const move = (id: string, provider: string) =>
      route('@/app/api/v1/recovery/accounts/[id]/sign-in-provider/route', 'PUT', `/api/v1/recovery/accounts/${id}/sign-in-provider`, glassCookie, { sign_in_provider_id: provider }, { id })
    // Google serves no rule for olive's domain yet.
    expect((await move(ids.olive, google)).status).toBe(409)
    // Not an owner.
    expect((await move(ids.ada, password)).status).toBe(403)
    // The organization's domain signs in with Google: olive moves onto it.
    await db.query(
      `INSERT INTO sign_in_domains (organization_id, domain, audience, provider_id, default_role_id, maximum_role_id, updated_by)
       VALUES ($1, 'recovery.test', 'internal', $2, core_member_role($1), $4, $3)`,
      [orgId, google, ids.olive, await roleId('owner')],
    )
    const moved = await move(ids.olive, google)
    expect(moved.status).toBe(200)
    expect(moved.json.data.sign_in_provider_id).toBe(google)
    expect((await call('/get-session', { cookie: olive })).json).toBeNull()
    // And back to password.
    expect((await move(ids.olive, password)).json.data.sign_in_provider_id).toBe(password)
  })

  it('power 1 resets an owner\'s or admin\'s sign-in and emails them a set-password link', async () => {
    const reset = (id: string, extra: Record<string, string> = {}) =>
      route('@/app/api/v1/recovery/accounts/[id]/reset-sign-in/route', 'POST', `/api/v1/recovery/accounts/${id}/reset-sign-in`, glassCookie, undefined, { id }, extra)
    expect((await reset(ids.mia)).status).toBe(403)
    expect((await reset(ids.glass)).status).toBe(403)
    expect((await reset('0a0a0a0a-0000-4000-8000-00000000abcd')).status).toBe(404)
    await signIn('ada@recovery.test', '192.0.2.13')
    const passwordOf = async (id: string) =>
      (await db.query(`SELECT password FROM auth_accounts WHERE account_id = $1 AND provider_id = 'credential'`, [id])).rows[0]?.password
    // No email: refused, and nothing is wiped; the screen says why.
    mail.configured = false
    const noEmail = await reset(ids.ada)
    expect(noEmail.status).toBe(409)
    expect(noEmail.json.error.message).toMatch(/email/i)
    expect(await passwordOf(ids.ada)).not.toBeNull()
    expect(await live(ids.ada)).toBeGreaterThan(0)
    mail.configured = true
    // The link cannot be queued: rolled back, nothing wiped.
    mail.fail = 1
    const unqueued = await reset(ids.ada)
    expect(unqueued.status).toBe(503)
    expect(await passwordOf(ids.ada)).not.toBeNull()
    expect(await live(ids.ada)).toBeGreaterThan(0)
    mail.sent.length = 0
    // A forged host never reaches the link: it is the configured address.
    const res = await reset(ids.ada, { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'https' })
    expect(res.status).toBe(200)
    expect(res.json.data.sessions_ended).toBeGreaterThanOrEqual(1)
    const pw = await db.query(`SELECT password FROM auth_accounts WHERE account_id = $1 AND provider_id = 'credential'`, [ids.ada])
    expect(pw.rows[0].password).toBeNull()
    const link = mail.sent.find(m => m.to === 'ada@recovery.test' && /set a new password/i.test(m.subject))
    expect(link?.text).toContain(`${ORIGIN}/set-password/`)
    expect(link?.text).not.toMatch(/evil\.example/)
    // The link goes to the person, never to the emergency account.
    expect(JSON.stringify(res.json)).not.toMatch(/set-password/)
  })

  it('every recovery row emails every active owner and admin once, and shows on the banner', async () => {
    const rows = await db.query(
      `SELECT l.id, l.action FROM audit_logs l WHERE l.organization_id = $1 AND l.action_category = 'recovery'`, [orgId])
    const actions = rows.rows.map(r => r.action)
    expect(actions).toEqual(expect.arrayContaining([
      'recovery.account_granted', 'recovery.sign_in_started', 'recovery.sign_in',
      'recovery.grant_owner', 'recovery.set_sign_in_provider', 'recovery.reset_sign_in',
    ]))
    const alerted = await db.query(`SELECT audit_log_id FROM aegis_recovery_alerts WHERE organization_id = $1`, [orgId])
    expect(alerted.rows.map(r => r.audit_log_id).sort()).toEqual(rows.rows.map(r => r.id).sort())

    // Nothing left to send, so a second sweep sends nothing.
    const { sendRecoveryAlerts } = await import('./recovery')
    const again: unknown[] = []
    expect(await sendRecoveryAlerts(db, async m => again.push(m))).toBe(0)

    // The latest row went to each active owner and admin.
    const last = (await db.query(
      `SELECT id FROM audit_logs WHERE organization_id = $1 AND action = 'recovery.reset_sign_in'`, [orgId])).rows[0].id
    const recipients = mail.sent.filter(m => m.relatedId === last).map(m => m.to).sort()
    const expected = (await db.query(`SELECT email FROM core_recovery_alert_recipients($1)`, [orgId])).rows.map(r => r.email).sort()
    expect(recipients).toEqual(expected)
    expect(expected).toEqual(expect.arrayContaining(['adam@recovery.test', 'olive@recovery.test']))

    const banner = await route('@/app/api/v1/recovery/activity/route', 'GET', '/api/v1/recovery/activity', sessionCookie((await signIn('adam@recovery.test', '192.0.2.14')).headers))
    expect(banner.status).toBe(200)
    expect(banner.json.data[0]).toMatchObject({ action: 'recovery.reset_sign_in' })
    expect(banner.json.data[0].summary).toMatch(/reset the sign-in/)
  })

  it('more than two owners is a recommendation; owners remove it, and replace it by making it again', async () => {
    const owner = sessionCookie((await signIn('adam@recovery.test', '192.0.2.15')).headers)
    await db.query(`INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, $2, $3)`, [ids.mia, await roleId('owner'), ids.olive])
    const recs = await route('@/app/api/v1/security-recommendations/route', 'GET', '/api/v1/security-recommendations', owner)
    expect(recs.json.data.map((r: { code: string }) => r.code)).toContain('more_than_two_owners')

    const removed = await route('@/app/api/v1/recovery/route', 'DELETE', '/api/v1/recovery', owner, { account_id: ids.glass })
    expect(removed.status).toBe(204)
    expect((await call('/get-session', { cookie: glassCookie })).json).toBeNull()
    expect((await route('@/app/api/v1/recovery/route', 'GET', '/api/v1/recovery', owner)).json.data).toBeNull()
    const made = await route('@/app/api/v1/recovery/route', 'PUT', '/api/v1/recovery', owner, { account_id: ids.glass })
    expect(made.status).toBe(200)
    const audit = await db.query(
      `SELECT action FROM audit_logs WHERE organization_id = $1 AND action IN ('recovery.account_removed', 'recovery.account_granted') ORDER BY chain_seq`, [orgId])
    expect(audit.rows.map(r => r.action)).toEqual(['recovery.account_granted', 'recovery.account_removed', 'recovery.account_granted'])
  })
  it('an alert counts as sent only when every email is queued; a failed row stays for the next sweep and the rest still go', async () => {
    const { alertRecoveryActivity, sendRecoveryAlerts } = await import('./recovery')
    await sendRecoveryAlerts(db, async () => 'job')
    const audit = async () =>
      (await db.query(`SELECT core_audit_recovery($1, 'recovery.sign_in_started', $2) AS id`, [ids.olive, ids.glass])).rows[0].id as string
    const claimed = async (id: string) =>
      (await db.query(`SELECT 1 FROM aegis_recovery_alerts WHERE audit_log_id = $1`, [id])).rowCount === 1
    const rows = [await audit(), await audit(), await audit()]
    // The queue answers null for the first row: that row stays pending, the others go.
    expect(await sendRecoveryAlerts(db, async m => (m.auditLogId === rows[0] ? null : 'job'))).toBe(2)
    expect(await claimed(rows[0])).toBe(false)
    expect(await claimed(rows[1])).toBe(true)
    expect(await claimed(rows[2])).toBe(true)
    // It throws for that row: still pending, and the sweep does not stop at it.
    const later = await audit()
    expect(await sendRecoveryAlerts(db, async m => {
      if (m.auditLogId === rows[0]) throw new Error('queue down')
      return 'job'
    })).toBe(1)
    expect(await claimed(rows[0])).toBe(false)
    expect(await claimed(later)).toBe(true)
    expect(await sendRecoveryAlerts(db, async () => 'job')).toBe(1)
    expect(await claimed(rows[0])).toBe(true)
    // The real queue's null answer (alertRecoveryActivity) leaves it pending too.
    const fourth = await audit()
    mail.fail = 100
    await alertRecoveryActivity(db)
    expect(await claimed(fourth)).toBe(false)
    mail.fail = 0
    await alertRecoveryActivity(db)
    expect(await claimed(fourth)).toBe(true)
  })

  it('the banner lists the rows until an administrator acknowledges them, whether or not the email went', async () => {
    const adam = sessionCookie((await signIn('adam@recovery.test', '192.0.2.16')).headers)
    const id = (await db.query(`SELECT core_audit_recovery($1, 'recovery.sign_in_started', $2) AS id`, [ids.olive, ids.glass])).rows[0].id
    const activity = () => route('@/app/api/v1/recovery/activity/route', 'GET', '/api/v1/recovery/activity', adam)
    const before = await activity()
    const row = before.json.data.find((r: { id: string }) => r.id === id)
    expect(row).toMatchObject({ emailed: false })
    const ack = await route('@/app/api/v1/recovery/activity/route', 'POST', '/api/v1/recovery/activity', adam, { up_to: before.json.data[0].id })
    expect(ack.status).toBe(200)
    expect((await activity()).json.data).toEqual([])
    // A member cannot acknowledge.
    const mia2 = await account('max', 'max@other.test')
    await db.query(`INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, $2, $3)`, [mia2, await roleId('member'), ids.olive])
    const max = sessionCookie((await signIn('max@other.test', '192.0.2.17')).headers)
    expect((await route('@/app/api/v1/recovery/activity/route', 'POST', '/api/v1/recovery/activity', max, { up_to: id })).status).toBe(403)
  })

  it('only an owner suspends, unsuspends or deletes the emergency account, or edits its person; each is a recovery row and alerted', async () => {
    await account('abe', 'abe@other.test')
    await db.query(`INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, $2, $3)`, [ids.abe, await roleId('admin'), ids.olive])
    const abe = sessionCookie((await signIn('abe@other.test', '192.0.2.18')).headers)
    const owner = await ownerCookie()
    const person = (await db.query(`SELECT person_id FROM accounts WHERE id = $1`, [ids.glass])).rows[0].person_id
    const suspend = (cookie: string) => route('@/app/api/v1/accounts/[id]/suspend/route', 'POST', `/api/v1/accounts/${ids.glass}/suspend`, cookie, { suspended_reason: 'test' }, { id: ids.glass })
    const unsuspend = (cookie: string) => route('@/app/api/v1/accounts/[id]/unsuspend/route', 'POST', `/api/v1/accounts/${ids.glass}/unsuspend`, cookie, undefined, { id: ids.glass })
    expect((await suspend(abe)).status).toBe(403)
    expect((await route('@/app/api/v1/people/[id]/route', 'DELETE', `/api/v1/people/${person}`, abe, undefined, { id: person })).status).toBe(403)
    expect((await route('@/app/api/v1/people/[id]/route', 'PATCH', `/api/v1/people/${person}`, abe, { email: 'other@recovery.test' }, { id: person })).status).toBe(403)
    // Erasing goes through aegis_erase_person, which refuses an admin here too.
    const { erasePerson, erasureRefusal } = await import('@/lib/person-erasure')
    const refused = await erasePerson(db, person, ids.abe).then(() => null, (e: unknown) => erasureRefusal(e))
    expect(refused).toMatchObject({ status: 403 })
    expect((await db.query(`SELECT status FROM accounts WHERE id = $1`, [ids.glass])).rows[0].status).toBe('active')

    mail.sent.length = 0
    expect((await suspend(owner)).status).toBe(200)
    expect((await unsuspend(abe)).status).toBe(403)
    expect((await unsuspend(owner)).status).toBe(200)
    const rows = await db.query(
      `SELECT id, action FROM audit_logs WHERE organization_id = $1 AND action_category = 'recovery'
          AND action IN ('recovery.account_suspended', 'recovery.account_unsuspended') ORDER BY chain_seq`, [orgId])
    expect(rows.rows.map(r => r.action)).toEqual(['recovery.account_suspended', 'recovery.account_unsuspended'])
    for (const r of rows.rows) expect(mail.sent.some(m => m.relatedId === r.id)).toBe(true)
    expect(mail.sent.find(m => m.relatedId === rows.rows[0].id)?.subject).toMatch(/suspended/i)
  })

  it('the emergency account gets no password reset by email code, even with the right code', async () => {
    const hashOf = async () =>
      (await db.query(`SELECT password FROM auth_accounts WHERE account_id = $1 AND provider_id = 'credential'`, [ids.glass])).rows[0].password
    const before = await hashOf()
    mail.sent.length = 0
    const sent = await call('/email-otp/send-verification-otp', { body: { email: GLASS, type: 'forget-password' }, ip: '192.0.2.60' })
    expect(sent.status).toBe(200)
    expect(mail.sent.filter(m => m.to === GLASS)).toEqual([])
    const stored = await db.query(
      `SELECT value FROM auth_verifications WHERE identifier LIKE 'forget-password%' AND identifier LIKE $1`, [`%${GLASS}`])
    const otp = String(stored.rows[0]?.value ?? '123456:0').split(':')[0]
    const reset = await call('/email-otp/reset-password', { body: { email: GLASS, otp, password: 'a brand new password' }, ip: '192.0.2.61' })
    expect(reset.status).toBe(400)
    expect(reset.json?.message).toBe('Invalid OTP')
    expect(await hashOf()).toBe(before)
  })

  it('its session reaches no Better Auth endpoint but reading the session and signing out', async () => {
    const { cookie } = await glassSignIn()
    for (const [path, body] of [
      ['/update-user', { name: 'Changed' }],
      ['/change-password', { currentPassword: PASSWORD, newPassword: 'another long password' }],
      ['/two-factor/generate-backup-codes', { password: PASSWORD }],
      ['/list-sessions', undefined],
      ['/passkey/generate-register-options', undefined],
      ['/list-accounts', undefined],
    ] as Array<[string, unknown]>) {
      const res = await call(path, { body, cookie })
      expect([path, res.status]).toEqual([path, 403])
    }
    expect((await call('/get-session', { cookie })).json?.user?.id).toBe(ids.glass)
    expect((await call('/sign-out', { body: {}, cookie })).status).toBe(200)
    expect(await live(ids.glass)).toBe(0)
  })
})
