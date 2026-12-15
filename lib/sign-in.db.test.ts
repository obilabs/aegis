/**
 * Sign-in on @obilabs/core 0.8.0, driven through Better Auth's own handler
 * (lib/auth.ts) against a real database: the refusals happen before a
 * credential is checked, sessions are devices, and an ended session works
 * nowhere.
 *
 * Better Auth keeps its own connection pool and commits, so this file builds
 * a database of its own (core SQL, then database/init.sql) on the server
 * AEGIS_TEST_DATABASE_URL names (a throwaway one in CI). Runs only when
 * AEGIS_TEST_DATABASE_URL is set.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { applyCoreSql } from '@obilabs/core/db'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

const ORIGIN = 'http://localhost:3000'
const SECRET = randomBytes(24).toString('hex')
const PASSWORD = 'correct horse battery'

suite('sign-in on core 0.8.0 (database, Better Auth handler)', () => {
  const dbName = `aegis_signin_${Math.random().toString(36).slice(2, 8)}`
  let admin: pg.Client
  let db: pg.Client
  let auth: typeof import('./auth').auth
  let orgId: string
  let ownerId: string
  const ids: Record<string, string> = {}

  /** Signs a session token the way Better Auth signs its cookie. */
  const signed = (token: string) =>
    `${token}.${createHmac('sha256', SECRET).update(token).digest('base64')}`
  const cookieFor = (token: string) => `better-auth.session_token=${encodeURIComponent(signed(token))}`

  async function call(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; ip?: string } = {}) {
    const headers = new Headers({ origin: ORIGIN, 'x-forwarded-for': init.ip ?? '192.0.2.10', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/130.0', ...init.headers })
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

  const signIn = (email: string, password = PASSWORD, ip?: string) =>
    call('/sign-in/email', { body: { email, password }, ip })

  /** The session cookie a reply set. */
  const sessionCookie = (headers: Headers) => {
    const c = headers.getSetCookie().find(x => x.startsWith('better-auth.session_token='))
    return c ? c.split(';')[0] : null
  }

  async function account(name: string, email: string, opts: { password?: boolean; verified?: boolean } = {}) {
    const p = await db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [orgId, name, email],
    )
    const a = await db.query(
      `INSERT INTO accounts (organization_id, person_id, email, name, status, email_verified)
       VALUES ($1, $2, $3, $4, 'active', $5) RETURNING id`,
      [orgId, p.rows[0].id, email, name, opts.verified ?? true],
    )
    const id = a.rows[0].id as string
    if (opts.password !== false) {
      const { hashPassword } = await import('./password')
      await db.query(
        `INSERT INTO auth_accounts (account_id, provider_id, provider_account_id, password) VALUES ($1, 'credential', $3, $2)`,
        [id, await hashPassword(PASSWORD), id],
      )
    }
    ids[name] = id
    return id
  }

  /** A live session made outside Better Auth (core checks its method against the pin). */
  async function session(accountId: string, method: string, token: string) {
    await db.query(
      `INSERT INTO auth_sessions (id, account_id, token, expires_at, product, client_kind, sign_in_method)
       VALUES (gen_random_uuid()::text, $1, $2, now() + interval '1 day', 'aegis', 'web', $3)`,
      [accountId, token, method],
    )
  }

  const live = async (accountId: string) =>
    (await db.query(
      `SELECT count(*)::int AS n FROM auth_sessions WHERE account_id = $1 AND ended_at IS NULL AND expires_at > now()`,
      [accountId],
    )).rows[0].n as number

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
    // pg_dump's init.sql empties search_path for its session.
    await db.query('RESET search_path')

    process.env.DATABASE_URL = target.toString()
    process.env.BETTER_AUTH_SECRET = SECRET
    process.env.BETTER_AUTH_URL = ORIGIN
    process.env.ALLOW_REGISTRATION = 'true'
    // Google is configured; its token endpoint is answered by googleToken below.
    process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com'
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-value'
    auth = (await import('./auth')).auth

    const { grantBootstrapOwner, syncBuiltInRoles } = await import('./role-store')
    orgId = (await db.query(
      `INSERT INTO organizations (name, setup_completed_at) VALUES ('Sign-in test', now()) RETURNING id`,
    )).rows[0].id
    await syncBuiltInRoles(db, orgId)
    ownerId = await account('olive', 'olive@signin.test')
    await grantBootstrapOwner(db, orgId, ownerId)
    // Google is a provider; partner.test (an outside domain) signs in with it.
    await db.query(`SELECT set_config('obilabs.core_seed', 'on', false)`)
    await db.query(`INSERT INTO sign_in_providers (organization_id, kind, name) VALUES ($1, 'social_google', 'Google')`, [orgId])
    await db.query(`SELECT set_config('obilabs.core_seed', 'off', false)`)
    const member = (await db.query(`SELECT core_member_role($1) AS id`, [orgId])).rows[0].id
    await db.query(
      `INSERT INTO sign_in_domains (organization_id, domain, audience, provider_id, default_role_id, maximum_role_id, updated_by)
       SELECT $1, 'partner.test', 'external', p.id, $2, $2, $3 FROM sign_in_providers p
        WHERE p.organization_id = $1 AND p.kind = 'social_google'`,
      [orgId, member, ownerId],
    )
    await account('gina', 'gina@partner.test', { password: false })
    await account('andy', 'andy@signin.test')
    await account('theo', 'theo@signin.test')
    await account('tina', 'tina@signin.test')
    await account('sam', 'sam@signin.test')
  }, 120_000)

  afterAll(async () => {
    await db?.end().catch(() => {})
    await (await import('./db')).pool.end().catch(() => {})
    await admin?.end().catch(() => {})
    // The database is left for the throwaway server to go with: Better
    // Auth's own pool still holds connections to it until the run ends.
  })

  it('a password sign-in makes a session that names its product, client kind, method and device', async () => {
    const r = await signIn('andy@signin.test')
    expect(r.status).toBe(200)
    const s = (await db.query(
      `SELECT product, client_kind, sign_in_method, pending_second_factor, device_label
         FROM auth_sessions WHERE account_id = $1 AND ended_at IS NULL`, [ids.andy],
    )).rows
    expect(s).toEqual([{ product: 'aegis', client_kind: 'web', sign_in_method: 'credential', pending_second_factor: false, device_label: 'Firefox on Windows' }])
  })

  it('an account pinned to Google is pinned at creation and refused a passkey and an email code', async () => {
    const pin = await db.query(
      `SELECT p.provider_key FROM accounts a JOIN sign_in_providers p ON p.id = a.sign_in_provider_id WHERE a.id = $1`, [ids.gina],
    )
    expect(pin.rows[0].provider_key).toBe('google')
    const { signInRefusal } = await import('./sign-in')
    expect(await signInRefusal(db, ids.gina, 'passkey')).toBe('not_pinned_method')
    expect(await signInRefusal(db, ids.gina, 'email-code')).toBe('not_pinned_method')

    // Email code: no code is sent, and even the right code signs nobody in.
    const sent = await call('/email-otp/send-verification-otp', { body: { email: 'gina@partner.test', type: 'sign-in' } })
    expect(sent.status).toBe(200)
    const stored = await db.query(`SELECT value FROM auth_verifications WHERE identifier = 'sign-in-otp-gina@partner.test'`)
    expect(stored.rows).toHaveLength(1)
    const otp = String(stored.rows[0].value).split(':')[0]
    const byCode = await call('/sign-in/email-otp', { body: { email: 'gina@partner.test', otp } })
    expect(byCode.status).toBe(400)
    expect(byCode.json?.message).toBe('Invalid OTP')
    expect(await live(ids.gina)).toBe(0)

    // Passkey: registration is refused for her (and the database refuses the row).
    await session(ids.gina, 'google', 'gina-google-session')
    const reg = await call('/passkey/generate-register-options', { headers: { cookie: cookieFor('gina-google-session') } })
    expect(reg.status).toBe(403)
    await expect(db.query(
      `INSERT INTO passkeys (account_id, public_key, credential_id, counter, device_type, backed_up)
       VALUES ($1, 'k', 'c-gina', 0, 'singleDevice', false)`, [ids.gina],
    )).rejects.toThrow(/outside provider/)
  })

  it('a refusal reads exactly like a wrong password or an unknown email', async () => {
    const pinned = await signIn('gina@partner.test', 'whatever', '192.0.2.40')
    const unknown = await signIn('nobody@signin.test', 'whatever', '192.0.2.41')
    expect(pinned.status).toBe(401)
    expect(pinned.json).toEqual(unknown.json)
  })

  it('disabling the pinned provider ends the sessions and refuses new ones', async () => {
    expect(await live(ids.gina)).toBe(1)
    await db.query(`UPDATE sign_in_providers SET enabled = false, updated_by = $2 WHERE organization_id = $1 AND kind = 'social_google'`, [orgId, ownerId])
    expect(await live(ids.gina)).toBe(0)
    const ended = await db.query(`SELECT ended_reason FROM auth_sessions WHERE account_id = $1`, [ids.gina])
    expect(ended.rows.map(r => r.ended_reason)).toEqual(['sign_in_method_disabled'])
    const { signInRefusal } = await import('./sign-in')
    expect(await signInRefusal(db, ids.gina, 'google')).toBe('method_disabled')
    await expect(session(ids.gina, 'google', 'gina-again')).rejects.toThrow(/disabled/)
    await db.query(`UPDATE sign_in_providers SET enabled = true, updated_by = $2 WHERE organization_id = $1 AND kind = 'social_google'`, [orgId, ownerId])
  })

  it('repeated failures slow the next attempt (429 with Retry-After), even with the right password', async () => {
    const ip = '198.51.100.20'
    for (let i = 0; i < 6; i++) expect((await signIn('theo@signin.test', 'wrong password', ip)).status).toBe(401)
    const r = await signIn('theo@signin.test', PASSWORD, ip)
    expect(r.status).toBe(429)
    expect(r.json?.code).toBe('TOO_MANY_ATTEMPTS')
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
    const s = await db.query(`SELECT status FROM accounts WHERE id = $1`, [ids.theo])
    expect(s.rows[0].status).toBe('active')
  })

  describe('one atomic attempt (core 0.8.0)', () => {
    const emailCount = async (email: string) => {
      const { throttleKeys } = await import('./sign-in')
      const keys = (await throttleKeys(db, SECRET, email, '203.0.113.1'))!
      const r = await db.query(
        `SELECT failure_count FROM sign_in_throttles WHERE organization_id = $1 AND subject_kind = 'email'
            AND subject_hash = core_throttle_hash($1, $2)`, [orgId, keys.emailKey])
      return r.rows[0]?.failure_count as number | undefined
    }

    it('asking for a reset code takes an attempt by every path, so it is held back like the others', async () => {
      await account('rhea', 'rhea@signin.test')
      const statuses: number[] = []
      for (let i = 0; i < 13; i++) {
        statuses.push((await call('/email-otp/request-password-reset', { body: { email: 'rhea@signin.test' }, ip: '198.51.100.33' })).status)
      }
      expect(statuses).toContain(429)
    })

    it('under second-factor-only an unknown email takes as long as a known one', async () => {
      await account('tess', 'tess@signin.test')
      for (let i = 0; i < 7; i++) {
        await signIn('tess@signin.test', 'wrong password', `198.51.100.${100 + i}`)
        await signIn('ghost@signin.test', 'wrong password', `198.51.100.${110 + i}`)
      }
      const timed = async (email: string, ip: string) => {
        const t = performance.now()
        const r = await signIn(email, 'wrong password', ip)
        expect(r.status).toBe(429)
        return performance.now() - t
      }
      const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
      const known: number[] = []
      const unknown: number[] = []
      for (let i = 0; i < 5; i++) {
        known.push(await timed('tess@signin.test', `198.51.100.${120 + i}`))
        unknown.push(await timed('ghost@signin.test', `198.51.100.${130 + i}`))
      }
      expect(median(unknown)).toBeGreaterThan(median(known) * 0.5)
    }, 60_000)

    it('a wrong password is counted once', async () => {
      await account('ona', 'ona@signin.test')
      expect((await signIn('ona@signin.test', 'wrong password', '198.51.100.31')).status).toBe(401)
      expect(await emailCount('ona@signin.test')).toBe(1)
      // A right one clears the email's count.
      expect((await signIn('ona@signin.test', PASSWORD, '198.51.100.31')).status).toBe(200)
      expect(await emailCount('ona@signin.test')).toBeUndefined()
    })

    it('parallel guesses wait for each other: only the free attempts and the one that starts the wait reach the password', async () => {
      await account('pam', 'pam@signin.test')
      const replies = await Promise.all(
        Array.from({ length: 20 }, () => signIn('pam@signin.test', 'wrong password', '198.51.100.32')),
      )
      const checked = replies.filter(r => r.status === 401).length
      expect(checked).toBe(6)
      expect(replies.filter(r => r.status === 429)).toHaveLength(14)
    })

    it('when only the email count holds it back, a password without a second factor answers like a wait, right or wrong', async () => {
      await account('sofia', 'sofia@signin.test')
      // Wrong passwords from many addresses: only the email's own count grows past its free attempts.
      for (let i = 0; i < 7; i++) await signIn('sofia@signin.test', 'wrong password', `198.51.100.${40 + i}`)
      const right = await signIn('sofia@signin.test', PASSWORD, '198.51.100.60')
      const wrong = await signIn('sofia@signin.test', 'wrong password', '198.51.100.61')
      expect(right.status).toBe(429)
      expect(wrong.status).toBe(429)
      expect(right.json?.code).toBe('TOO_MANY_ATTEMPTS')
      expect(wrong.json?.code).toBe('TOO_MANY_ATTEMPTS')
      expect(Number(right.headers.get('retry-after'))).toBeGreaterThan(0)
      expect(await live(ids.sofia)).toBe(0)
    })

    it('when only the email count holds it back, password and code still get in, and the session records the code', async () => {
      await account('zoe', 'zoe@signin.test')
      const s = await signIn('zoe@signin.test', PASSWORD, '198.51.100.70')
      const cookie = sessionCookie(s.headers)!
      const enable = await call('/two-factor/enable', { body: { password: PASSWORD }, headers: { cookie } })
      const { totpFromUri } = await import('./test-totp')
      const uri = enable.json.totpURI as string
      expect((await call('/two-factor/verify-totp', { body: { code: totpFromUri(uri) }, headers: { cookie } })).status).toBe(200)
      for (let i = 0; i < 7; i++) await signIn('zoe@signin.test', 'wrong password', `198.51.100.${80 + i}`)
      // A wrong password still answers like a wait.
      expect((await signIn('zoe@signin.test', 'wrong password', '198.51.100.90')).status).toBe(429)
      const first = await signIn('zoe@signin.test', PASSWORD, '198.51.100.91')
      expect(first.json?.twoFactorRedirect).toBe(true)
      const pending = first.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ')
      const done = await call('/two-factor/verify-totp', { body: { code: totpFromUri(uri) }, headers: { cookie: pending }, ip: '198.51.100.91' })
      expect(done.status).toBe(200)
      const row = await db.query(
        `SELECT second_factor FROM auth_sessions WHERE account_id = $1 AND ended_at IS NULL ORDER BY created_at DESC LIMIT 1`, [ids.zoe])
      expect(row.rows[0].second_factor).toBe('totp')
    })
  })

  it('an ended session works neither as a cookie nor as a bearer token; a bare token never does', async () => {
    const r = await signIn('andy@signin.test', PASSWORD, '192.0.2.50')
    expect(r.status).toBe(200)
    const cookie = sessionCookie(r.headers)!
    const bearer = r.headers.get('set-auth-token')!
    expect(cookie).toBeTruthy()
    expect(bearer).toBeTruthy()
    expect((await call('/get-session', { headers: { cookie } })).json?.user?.id).toBe(ids.andy)
    expect((await call('/get-session', { headers: { authorization: `Bearer ${bearer}` } })).json?.user?.id).toBe(ids.andy)
    // The unsigned token alone is refused (signed bearer tokens only).
    const bare = decodeURIComponent(cookie.split('=')[1]).split('.')[0]
    expect((await call('/get-session', { headers: { authorization: `Bearer ${bare}` } })).json).toBeNull()

    const id = (await db.query(`SELECT id FROM auth_sessions WHERE token = $1`, [bare])).rows[0].id
    const { endOwnSession } = await import('./session-devices')
    expect(await endOwnSession(db, ids.andy, id)).toBe(true)
    expect((await call('/get-session', { headers: { cookie } })).json).toBeNull()
    expect((await call('/get-session', { headers: { authorization: `Bearer ${bearer}` } })).json).toBeNull()
    const row = (await db.query(`SELECT ended_reason, ended_by FROM auth_sessions WHERE id = $1`, [id])).rows[0]
    expect(row).toEqual({ ended_reason: 'revoked', ended_by: ids.andy })
  })

  it("the account's sign-in provider is not sent to the browser", async () => {
    const r = await signIn('andy@signin.test', PASSWORD, '192.0.2.55')
    expect(r.status).toBe(200)
    expect(r.json?.user?.id).toBe(ids.andy)
    expect(r.json.user).not.toHaveProperty('signInProviderId')
    const s = await call('/get-session', { headers: { cookie: sessionCookie(r.headers)! } })
    expect(s.json?.user?.id).toBe(ids.andy)
    expect(s.json.user).not.toHaveProperty('signInProviderId')
  })

  it('the device routes: my devices, sign out the others, an admin signs a person out everywhere', async () => {
    const a = await signIn('andy@signin.test', PASSWORD, '192.0.2.60')
    const b = await signIn('andy@signin.test', PASSWORD, '192.0.2.61')
    const cookie = sessionCookie(b.headers)!
    const req = (path: string, method = 'GET', c = cookie) =>
      new Request(`${ORIGIN}${path}`, { method, headers: { cookie: c, origin: ORIGIN } })
    const list = await (await import('@/app/api/v1/sessions/route')).GET(req('/api/v1/sessions') as never)
    const devices = (await list.json()).data as Array<{ id: string; is_current: boolean; person_name: string }>
    expect(devices.length).toBeGreaterThanOrEqual(2)
    expect(devices.filter(d => d.is_current)).toHaveLength(1)

    const others = await (await import('@/app/api/v1/sessions/end-others/route')).POST(req('/api/v1/sessions/end-others', 'POST') as never)
    expect((await others.json()).data.ended).toBeGreaterThanOrEqual(1)
    expect(await live(ids.andy)).toBe(1)
    expect((await call('/get-session', { headers: { cookie: sessionCookie(a.headers)! } })).json).toBeNull()

    // A member may not end someone else's sessions; the owner may.
    const endAll = (await import('@/app/api/v1/accounts/[id]/sessions/end-all/route')).POST
    const byAndy = await endAll(req(`/api/v1/accounts/${ids.olive}/sessions/end-all`, 'POST') as never, { params: Promise.resolve({ id: ids.olive }) })
    expect(byAndy.status).toBe(403)
    const o = await signIn('olive@signin.test', PASSWORD, '192.0.2.62')
    const byOwner = await endAll(
      req(`/api/v1/accounts/${ids.andy}/sessions/end-all`, 'POST', sessionCookie(o.headers)!) as never,
      { params: Promise.resolve({ id: ids.andy }) },
    )
    expect(byOwner.status).toBe(200)
    expect((await byOwner.json()).data.ended).toBe(1)
    expect(await live(ids.andy)).toBe(0)
  })

  it('the session cap ends the least recently used device; a session waiting for its second factor is exempt', async () => {
    await db.query(`UPDATE sign_in_settings SET max_sessions_per_person = 2 WHERE organization_id = $1`, [orgId])
    await session(ids.tina, 'credential', 'tina-1')
    await session(ids.tina, 'credential', 'tina-2')
    await db.query(`UPDATE accounts SET two_factor_enabled = true WHERE id = $1`, [ids.tina])
    for (let i = 0; i < 3; i++) {
      const r = await signIn('tina@signin.test', PASSWORD, '192.0.2.70')
      expect(r.json?.twoFactorRedirect).toBe(true)
    }
    // Password right, code not given: nobody was signed out, and nothing is left behind.
    expect(await live(ids.tina)).toBe(2)
    const rows = await db.query(`SELECT count(*)::int AS n FROM auth_sessions WHERE account_id = $1`, [ids.tina])
    expect(rows.rows[0].n).toBe(2)

    await db.query(`UPDATE accounts SET two_factor_enabled = false WHERE id = $1`, [ids.tina])
    expect((await signIn('tina@signin.test', PASSWORD, '192.0.2.70')).status).toBe(200)
    expect(await live(ids.tina)).toBe(2)
    const capped = await db.query(`SELECT token FROM auth_sessions WHERE account_id = $1 AND ended_reason = 'session_cap'`, [ids.tina])
    expect(capped.rows).toHaveLength(1)
    await db.query(`UPDATE sign_in_settings SET max_sessions_per_person = 10 WHERE organization_id = $1`, [orgId])
  })

  it('a suspended account is refused like a wrong password, and its sessions end', async () => {
    const r = await signIn('sam@signin.test', PASSWORD, '203.0.113.90')
    expect(r.status).toBe(200)
    await db.query(`UPDATE accounts SET status = 'suspended', suspended_at = now(), suspended_by = $2, suspended_reason = 'test' WHERE id = $1`, [ids.sam, ownerId])
    expect(await live(ids.sam)).toBe(0)
    const again = await signIn('sam@signin.test', PASSWORD, '203.0.113.91')
    expect(again.status).toBe(401)
    expect(again.json?.message).toBe('Invalid email or password')
  })

  describe('Google for the organization domains (core 0.7.1)', () => {
    /** The ID token Google's token endpoint answers with next (unsigned: Aegis reads, Google signed). */
    let nextClaims: Record<string, unknown> = {}
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
    const realFetch = globalThis.fetch

    beforeAll(async () => {
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        if (u.startsWith('https://oauth2.googleapis.com/token')) {
          const idToken = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
            iss: 'https://accounts.google.com', aud: process.env.GOOGLE_CLIENT_ID, iat: 1, exp: 9999999999, ...nextClaims,
          })}.c2ln`
          return new Response(JSON.stringify({
            access_token: 'google-access', id_token: idToken, expires_in: 3600, token_type: 'Bearer', scope: 'openid email profile',
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return realFetch(input, init)
      })
      // An existing password account at the domain, made before the rule.
      await account('pam', 'pam@corp.test')
      await db.query(
        `INSERT INTO organization_domains (organization_id, domain, domain_type, allow_self_registration)
         VALUES ($1, 'corp.test', 'internal', true), ($1, 'signin.test', 'internal', true)`,
        [orgId],
      )
      await startupRule()
    })

    afterAll(() => { vi.unstubAllGlobals() })

    /** "Sign in with Google" through Google's redirect; returns where Aegis sends the browser. */
    async function viaGoogle(claims: Record<string, unknown>) {
      nextClaims = claims
      const start = await call('/sign-in/social', {
        body: { provider: 'google', callbackURL: '/portal/dashboard', errorCallbackURL: '/signin' },
      })
      expect(start.status).toBe(200)
      const state = new URL(start.json.url).searchParams.get('state')!
      const stateCookie = start.headers.getSetCookie().map(c => c.split(';')[0]).join('; ')
      const back = await call(`/callback/google?code=google-code&state=${encodeURIComponent(state)}`, {
        headers: { cookie: stateCookie },
      })
      return { status: back.status, location: back.headers.get('location') ?? '', cookie: sessionCookie(back.headers) }
    }

    const workspace = (email: string) => ({ sub: `g-${email}`, email, email_verified: true, hd: email.split('@')[1], name: 'Gwen' })

    it('makes one internal Google rule per organization domain, and running again changes nothing', async () => {
      await startupRule()
      const r = await db.query(
        `SELECT d.domain, d.audience, p.provider_key FROM sign_in_domains d JOIN sign_in_providers p ON p.id = d.provider_id
          WHERE d.organization_id = $1 AND d.domain IN ('corp.test', 'signin.test') ORDER BY d.domain`, [orgId],
      )
      expect(r.rows).toEqual([
        { domain: 'corp.test', audience: 'internal', provider_key: 'google' },
        { domain: 'signin.test', audience: 'internal', provider_key: 'google' },
      ])
    })

    it('a staff member signs up with Google, signs out, signs in with Google again, and stays pinned to Google', async () => {
      const first = await viaGoogle(workspace('gwen@corp.test'))
      expect(first.status).toBe(302)
      expect(first.location).toContain('/portal/dashboard')
      expect(first.cookie).toBeTruthy()
      const a = await db.query(
        `SELECT a.id, p.provider_key, pe.person_type FROM accounts a
           JOIN sign_in_providers p ON p.id = a.sign_in_provider_id JOIN people pe ON pe.id = a.person_id
          WHERE a.email = 'gwen@corp.test'`,
      )
      expect(a.rows).toHaveLength(1)
      expect(a.rows[0]).toMatchObject({ provider_key: 'google', person_type: 'staff' })
      ids.gwen = a.rows[0].id

      expect((await call('/sign-out', { body: {}, headers: { cookie: first.cookie! } })).status).toBe(200)
      expect(await live(ids.gwen)).toBe(0)

      const again = await viaGoogle(workspace('gwen@corp.test'))
      expect(again.status).toBe(302)
      expect(again.location).toContain('/portal/dashboard')
      expect((await call('/get-session', { headers: { cookie: again.cookie! } })).json?.user?.id).toBe(ids.gwen)
      const links = await db.query(`SELECT provider_id FROM auth_accounts WHERE account_id = $1`, [ids.gwen])
      expect(links.rows).toEqual([{ provider_id: 'google' }])
      expect(await pinnedKey(ids.gwen)).toBe('google')
    })

    it('the Google staff member is refused a password and a passkey', async () => {
      const pw = await signIn('gwen@corp.test', PASSWORD, '192.0.2.80')
      expect(pw.status).toBe(401)
      expect(pw.json?.message).toBe('Invalid email or password')
      const g = await viaGoogle(workspace('gwen@corp.test'))
      const reg = await call('/passkey/generate-register-options', { headers: { cookie: g.cookie! } })
      expect(reg.status).toBe(403)
      await expect(db.query(
        `INSERT INTO passkeys (account_id, public_key, credential_id, counter, device_type, backed_up)
         VALUES ($1, 'k', 'c-gwen', 0, 'singleDevice', false)`, [ids.gwen],
      )).rejects.toThrow()
    })

    it('a Google account at the internal domain without that hosted domain, or unverified, is refused and nobody is made', async () => {
      for (const claims of [
        { sub: 'g-no-hd', email: 'mal@corp.test', email_verified: true, name: 'Mal' },
        { sub: 'g-other-hd', email: 'mal@corp.test', email_verified: true, hd: 'elsewhere.test', name: 'Mal' },
        { sub: 'g-unverified', email: 'mal@corp.test', email_verified: false, hd: 'corp.test', name: 'Mal' },
      ]) {
        const r = await viaGoogle(claims)
        expect(r.status).toBe(302)
        expect(r.location).toContain('/signin')
        expect(r.location).toContain('error=')
        expect(r.cookie).toBeNull()
      }
      // The same hosted-domain mismatch for someone who already has an account.
      const g = await viaGoogle({ ...workspace('gwen@corp.test'), hd: undefined })
      expect(g.location).toContain('/signin')
      expect(g.cookie).toBeNull()
      const made = await db.query(`SELECT count(*)::int AS n FROM accounts WHERE email = 'mal@corp.test'`)
      expect(made.rows[0].n).toBe(0)
    })

    it('a password sign-up at a Google domain is refused before anything is written, and the real person still gets in with Google', async () => {
      const before = await db.query(`SELECT (SELECT count(*) FROM accounts)::int AS a, (SELECT count(*) FROM people)::int AS p`)
      const r = await call('/sign-up/email', { body: { email: 'vic@corp.test', password: PASSWORD, name: 'Not Vic' }, ip: '192.0.2.90' })
      expect(r.status).toBe(403)
      const after = await db.query(`SELECT (SELECT count(*) FROM accounts)::int AS a, (SELECT count(*) FROM people)::int AS p`)
      expect(after.rows[0]).toEqual(before.rows[0])
      const g = await viaGoogle(workspace('vic@corp.test'))
      expect(g.location).toContain('/portal/dashboard')
      expect(g.cookie).toBeTruthy()
    })

    it('a second Google identity with the same email is not linked to the account', async () => {
      const other = await viaGoogle({ ...workspace('gwen@corp.test'), sub: 'g-someone-else' })
      expect(other.location).toContain('/signin')
      expect(other.cookie).toBeNull()
      const links = await db.query(`SELECT provider_account_id FROM auth_accounts WHERE account_id = $1`, [ids.gwen])
      expect(links.rows).toEqual([{ provider_account_id: 'g-gwen@corp.test' }])
    })

    it('an internal rule covers its exact domain only: a subdomain address is refused', async () => {
      const r = await viaGoogle({ sub: 'g-eve', email: 'eve@sub.corp.test', email_verified: true, hd: 'sub.corp.test', name: 'Eve' })
      expect(r.location).toContain('/signin')
      const made = await db.query(`SELECT count(*)::int AS n FROM accounts WHERE email = 'eve@sub.corp.test'`)
      expect(made.rows[0].n).toBe(0)
    })

    it('outside any internal rule, Google still needs the hosted domain of the email and a verified email', async () => {
      const r = await viaGoogle({ sub: 'g-x', email: 'x@norule.test', email_verified: true, hd: 'evil.test', name: 'X' })
      expect(r.location).toContain('/signin')
      expect(r.cookie).toBeNull()
    })

    it('existing password accounts at the domain keep their password, the setup owner included', async () => {
      expect(await pinnedKey(ids.pam)).toBe('credential')
      expect((await signIn('pam@corp.test', PASSWORD, '192.0.2.81')).status).toBe(200)
      expect(await pinnedKey(ownerId)).toBe('credential')
      expect((await signIn('olive@signin.test', PASSWORD, '192.0.2.82')).status).toBe(200)
    })

    it('an invitation at a Google domain is active at once and has no password link', async () => {
      const o = await signIn('olive@signin.test', PASSWORD, '192.0.2.83')
      const { POST } = await import('@/app/api/v1/accounts/invitations/route')
      const res = await POST(new Request(`${ORIGIN}/api/v1/accounts/invitations`, {
        method: 'POST',
        headers: { cookie: sessionCookie(o.headers)!, origin: ORIGIN, 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'ivy@corp.test', first_name: 'Ivy', last_name: 'Example', person_type: 'staff' }),
      }) as never)
      expect(res.status).toBe(201)
      const body = (await res.json()).data
      expect(body).toMatchObject({ sign_in_with: 'google', set_password_url: null })
      const a = await db.query(
        `SELECT a.status, p.provider_key FROM accounts a JOIN sign_in_providers p ON p.id = a.sign_in_provider_id
          WHERE a.email = 'ivy@corp.test'`,
      )
      expect(a.rows[0]).toEqual({ status: 'active', provider_key: 'google' })
    })

    /** A refused Google sign-in: back on /signin with an error, signed in as nobody, nothing made. */
    async function refusedViaGoogle(email: string) {
      const r = await viaGoogle(workspace(email))
      expect(r.status).toBe(302)
      expect(r.location).toContain('/signin')
      expect(r.location).toContain('error=SIGN_IN_REFUSED')
      expect(r.cookie).toBeNull()
      return r
    }

    it('a Google sign-up the signup rules refuse ends on /signin with one message, and nobody is made', async () => {
      const made = async (email: string) =>
        (await db.query(`SELECT count(*)::int AS n FROM accounts WHERE email = $1`, [email])).rows[0].n as number

      // Self-registration closed for the domain.
      await db.query(`UPDATE organization_domains SET allow_self_registration = false WHERE organization_id = $1 AND domain = 'corp.test'`, [orgId])
      process.env.ALLOW_REGISTRATION = 'false'
      try {
        const r = await refusedViaGoogle('newcomer@corp.test')
        expect(decodeURIComponent(r.location)).not.toContain('Self-registration')
        expect(await made('newcomer@corp.test')).toBe(0)
      } finally {
        process.env.ALLOW_REGISTRATION = 'true'
        await db.query(`UPDATE organization_domains SET allow_self_registration = true WHERE organization_id = $1 AND domain = 'corp.test'`, [orgId])
      }

      // The email already belongs to someone in the directory.
      await db.query(
        `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', 'Dee', 'dee@corp.test')`, [orgId])
      await refusedViaGoogle('dee@corp.test')
      expect(await made('dee@corp.test')).toBe(0)

      // Setup is not finished yet.
      await db.query(`UPDATE organizations SET setup_completed_at = NULL WHERE id = $1`, [orgId])
      try {
        await refusedViaGoogle('early@corp.test')
        expect(await made('early@corp.test')).toBe(0)
      } finally {
        await db.query(`UPDATE organizations SET setup_completed_at = now() WHERE id = $1`, [orgId])
      }
    })

    it('a suspended Google account ends on /signin with no session', async () => {
      const first = await viaGoogle(workspace('sue@corp.test'))
      expect(first.cookie).toBeTruthy()
      const id = (await db.query(`SELECT id FROM accounts WHERE email = 'sue@corp.test'`)).rows[0].id
      await db.query(
        `UPDATE accounts SET status = 'suspended', suspended_at = now(), suspended_by = $2, suspended_reason = 'test' WHERE id = $1`,
        [id, ownerId])
      expect(await live(id)).toBe(0)
      await refusedViaGoogle('sue@corp.test')
      expect(await live(id)).toBe(0)
    })

    /** What startup and setup run (in a transaction, as they do). */
    async function startupRule() {
      const { ensureGoogleProvider } = await import('./sign-in')
      await db.query('BEGIN')
      await ensureGoogleProvider(db, orgId)
      await db.query('COMMIT')
    }

    async function pinnedKey(accountId: string) {
      const { pinnedProviderKey } = await import('./sign-in')
      return pinnedProviderKey(db, accountId)
    }
  })

  describe('review fixes', () => {
    async function customRole(name: string, permissions: string[]) {
      const r = await db.query(
        `INSERT INTO roles (organization_id, name, description, is_built_in, created_by) VALUES ($1, $2, 'test', false, $3) RETURNING id`,
        [orgId, name, ownerId],
      )
      await db.query(`INSERT INTO role_permissions (role_id, permission) SELECT $1, unnest($2::text[])`, [r.rows[0].id, permissions])
      return r.rows[0].id as string
    }
    async function grant(accountId: string, roleId: string) {
      await db.query(`DELETE FROM account_roles WHERE account_id = $1`, [accountId])
      await db.query(`INSERT INTO account_roles (account_id, role_id, granted_by) VALUES ($1, $2, $3)`, [accountId, roleId, ownerId])
    }
    const route = (path: string, cookie: string, method = 'POST', body?: unknown) =>
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: { cookie, origin: ORIGIN, 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })

    beforeAll(async () => {
      await account('rita', 'rita@review.test')
      await account('paula', 'paula@review.test')
      await account('mona', 'mona@review.test')
      await account('tess', 'tess@review.test')
      await account('dora', 'dora@review.test')
      await grant(ids.rita, await customRole('Account helper', ['accounts:read', 'accounts:write']))
      await grant(ids.paula, await customRole('Password helper', ['accounts:read', 'passwords:write']))
    })

    it('an administrator password reset needs passwords:write and the target rule, and is audited', async () => {
      const { POST } = await import('@/app/api/v1/accounts/[id]/password-reset/route')
      const reset = async (actor: string, target: string) => {
        const s = await signIn(`${actor}@review.test`, PASSWORD, `192.0.2.1${actor.length}`)
        return POST(route(`/api/v1/accounts/${target}/password-reset`, sessionCookie(s.headers)!, 'POST', { revoke_current: true }) as never,
          { params: Promise.resolve({ id: target }) })
      }
      // accounts:write alone is not enough.
      expect((await reset('rita', ids.mona)).status).toBe(403)
      // passwords:write, but not on the owner.
      expect((await reset('paula', ownerId)).status).toBe(403)
      expect((await signIn('olive@signin.test', PASSWORD, '192.0.2.120')).status).toBe(200)
      // passwords:write on an ordinary account: the link, and an audit row.
      const ok = await reset('paula', ids.mona)
      expect(ok.status).toBe(200)
      expect((await ok.json()).data.set_password_url).toBeTruthy()
      const audit = await db.query(
        `SELECT count(*)::int AS n FROM audit_logs WHERE action = 'account.password_reset' AND target_id = $1`, [ids.mona],
      )
      expect(audit.rows[0].n).toBe(1)
    })

    it("only someone who may act on the owner lists the owner's devices", async () => {
      const s = await signIn('paula@review.test', PASSWORD, '192.0.2.130')
      const { GET } = await import('@/app/api/v1/accounts/[id]/sessions/route')
      const res = await GET(route(`/api/v1/accounts/${ownerId}/sessions`, sessionCookie(s.headers)!, 'GET') as never,
        { params: Promise.resolve({ id: ownerId }) })
      expect(res.status).toBe(403)
    })

    it('an email code for an account with two-factor on reads like a wrong code', async () => {
      await db.query(`UPDATE accounts SET two_factor_enabled = true WHERE id = $1`, [ids.tess])
      const tess = await call('/sign-in/email-otp', { body: { email: 'tess@review.test', otp: '123456' }, ip: '192.0.2.140' })
      const nobody = await call('/sign-in/email-otp', { body: { email: 'nobody@review.test', otp: '123456' }, ip: '192.0.2.141' })
      expect(tess.status).toBe(nobody.status)
      expect(tess.json).toEqual(nobody.json)
    })

    it('password reset by email code goes through the throttle', async () => {
      const ip = '198.51.100.70'
      let last = 0
      for (let i = 0; i < 8; i++) {
        last = (await call('/email-otp/reset-password', {
          body: { email: 'dora@review.test', otp: '000000', password: 'a new password 123' }, ip,
        })).status
        if (last === 429) break
      }
      expect(last).toBe(429)
    })

    it('a refused password sign-in takes about as long as a wrong password', async () => {
      const time = async (email: string, ip: string) => {
        const t = performance.now()
        const r = await signIn(email, 'not the password', ip)
        expect(r.status).toBe(401)
        return performance.now() - t
      }
      const refused: number[] = []
      const wrong: number[] = []
      for (let i = 0; i < 3; i++) {
        refused.push(await time('gina@partner.test', `203.0.113.${10 + i}`))
        wrong.push(await time('paula@review.test', `203.0.113.${20 + i}`))
      }
      const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[1]
      expect(median(refused)).toBeGreaterThan(median(wrong) * 0.4)
    })
  })

  describe('an email-code sign-in by an account whose email is not verified yet', () => {
    /** A code as Better Auth stores it (plain, no attempts yet), without sending an email. */
    async function code(type: 'sign-in' | 'forget-password', email: string) {
      const otp = String(100000 + Math.floor(Math.random() * 900000))
      await db.query(`DELETE FROM auth_verifications WHERE identifier = $1`, [`${type}-otp-${email}`])
      await db.query(
        `INSERT INTO auth_verifications (identifier, value, expires_at) VALUES ($1, $2, now() + interval '5 minutes')`,
        [`${type}-otp-${email}`, `${otp}:0`])
      return otp
    }

    async function removals(accountId: string) {
      // The audit row is written after the reply.
      for (let i = 0; i < 20; i++) {
        const r = await db.query(
          `SELECT action_category, changes_after->>'method' AS method FROM audit_logs
            WHERE action = 'auth.password.remove' AND actor_id = $1`, [accountId])
        if (r.rows.length > 0) return r.rows
        await new Promise(res => setTimeout(res, 100))
      }
      return []
    }

    it('verifies the email, removes the earlier password, ends the other sessions, and audits the removal', async () => {
      const id = await account('una', 'una@unverified.test', { verified: false })
      await session(id, 'credential', 'una-before')
      const r = await call('/sign-in/email-otp', { body: { email: 'una@unverified.test', otp: await code('sign-in', 'una@unverified.test') }, ip: '192.0.2.150' })
      expect(r.status).toBe(200)
      const a = await db.query(`SELECT email_verified FROM accounts WHERE id = $1`, [id])
      expect(a.rows[0].email_verified).toBe(true)
      const links = await db.query(`SELECT count(*)::int AS n FROM auth_accounts WHERE account_id = $1`, [id])
      expect(links.rows[0].n).toBe(0)
      // The session from before is ended (kept on the device list); the new one is live.
      const ended = await db.query(`SELECT ended_reason FROM auth_sessions WHERE account_id = $1 AND ended_at IS NOT NULL`, [id])
      expect(ended.rows).toEqual([{ ended_reason: 'signed_out' }])
      expect(await live(id)).toBe(1)
      expect(await removals(id)).toEqual([{ action_category: 'delete', method: 'otp_sign-in' }])
      // The old password no longer signs in.
      expect((await signIn('una@unverified.test', PASSWORD, '192.0.2.151')).status).toBe(401)
    })

    it('the person then sets a new password with a reset code and signs in with it', async () => {
      const email = 'una@unverified.test'
      const reset = await call('/email-otp/reset-password', {
        body: { email, otp: await code('forget-password', email), password: 'a new password 456' }, ip: '192.0.2.152',
      })
      expect(reset.status).toBe(200)
      const links = await db.query(`SELECT provider_id FROM auth_accounts WHERE account_id = $1`, [ids.una])
      expect(links.rows).toEqual([{ provider_id: 'credential' }])
      expect((await signIn(email, 'a new password 456', '192.0.2.153')).status).toBe(200)
    })

    it('a verified account keeps its password after an email-code sign-in, and nothing is removed', async () => {
      const id = await account('vera', 'vera@unverified.test')
      const r = await call('/sign-in/email-otp', { body: { email: 'vera@unverified.test', otp: await code('sign-in', 'vera@unverified.test') }, ip: '192.0.2.154' })
      expect(r.status).toBe(200)
      expect((await signIn('vera@unverified.test', PASSWORD, '192.0.2.155')).status).toBe(200)
      const none = await db.query(`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'auth.password.remove' AND actor_id = $1`, [id])
      expect(none.rows[0].n).toBe(0)
    })
  })
})
