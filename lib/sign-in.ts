/**
 * Sign-in rules on @obilabs/core 0.7.0 (core README section 6).
 *
 * Better Auth checks credentials and issues sessions; core holds the rest:
 * each account's pinned sign-in method (`accounts.sign_in_provider_id`),
 * the throttle (`sign_in_throttles`) and the session columns that make a
 * session a device. This module is the one place Aegis talks to those:
 *
 *   - `signInMethodFor(path, ...)`: the method a new session is made with
 *     (`credential`, `google`, `passkey`, `email-code`), which core checks
 *     against the pin.
 *   - `signInRefusal(...)`: core_sign_in_refusal. Its reason never reaches the
 *     person signing in: every refusal reads like a wrong password or code.
 *   - `throttleKeys`, `signInAttempt`, `recordSuccess`: the throttle (core
 *     0.8.0's atomic attempt), keyed by an HMAC (install secret) of core's normalised email
 *     and address, so neither is stored.
 *   - `deviceLabel`, `roughLocation`: what the device list shows.
 */
import { createHmac } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

type Db = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>

/** The product this session belongs to (auth_sessions.product). */
export const PRODUCT = 'aegis'

/** The message for every refused password sign-in: the same as a wrong password. */
export const PASSWORD_REFUSAL = { message: 'Invalid email or password', code: 'INVALID_EMAIL_OR_PASSWORD' } as const
/** The message for every refused sign-in by email code: the same as a wrong code. */
export const EMAIL_CODE_REFUSAL = { message: 'Invalid OTP', code: 'INVALID_OTP' } as const
/** Every other refused sign-in (passkey, Google, a session refused by the database). */
export const SIGN_IN_REFUSED =
  'Sign-in was refused. Use the way you normally sign in, or ask your administrator.'

/**
 * The sign-in method of a session Better Auth is about to create, from the
 * auth path that creates it. Null for a path that does not sign anyone in:
 * the session is then refused (fails closed).
 *
 *   /sign-in/email, /sign-up/email, /change-password, /two-factor/* -> credential
 *     (the second factor always follows a password in Aegis)
 *   /sign-in/email-otp -> email-code
 *   /passkey/verify-authentication -> passkey
 *   /callback/:id, /sign-in/social -> the provider (google)
 */
export function signInMethodFor(
  path: string | null | undefined,
  params?: { id?: string } | null,
  body?: unknown,
): string | null {
  if (!path) return null
  if (path === '/sign-in/email' || path === '/sign-up/email' || path === '/change-password') return 'credential'
  if (path.startsWith('/two-factor/')) return 'credential'
  if (path === '/sign-in/email-otp') return 'email-code'
  if (path === '/passkey/verify-authentication') return 'passkey'
  if (path.startsWith('/callback/')) {
    const id = params?.id ?? path.slice('/callback/'.length)
    return id && !id.startsWith(':') ? id : null
  }
  if (path === '/sign-in/social') {
    const provider = (body as { provider?: unknown } | null | undefined)?.provider
    return typeof provider === 'string' ? provider : null
  }
  return null
}

/** Why core refuses this sign-in, or null when it may go ahead (core_sign_in_refusal). */
export async function signInRefusal(db: Db, accountId: string, method: string): Promise<string | null> {
  const r = await db.query<{ refusal: string | null }>(
    'SELECT core_sign_in_refusal($1::uuid, $2) AS refusal',
    [accountId, method],
  )
  return r.rows[0]?.refusal ?? null
}

/** The account of an email in the organization, if any (not deleted). */
export async function accountIdForEmail(db: Db, email: string): Promise<string | null> {
  const r = await db.query<{ id: string }>(
    `SELECT id FROM accounts WHERE lower(email) = core_normalize_email($1) AND status <> 'deleted' LIMIT 1`,
    [email],
  )
  return r.rows[0]?.id ?? null
}

/** The provider key the account is pinned to ('credential', 'google', ...). */
export async function pinnedProviderKey(db: Db, accountId: string): Promise<string | null> {
  const r = await db.query<{ key: string }>(
    `SELECT p.provider_key AS key FROM accounts a JOIN sign_in_providers p ON p.id = a.sign_in_provider_id
      WHERE a.id = $1::uuid`,
    [accountId],
  )
  return r.rows[0]?.key ?? null
}

/** The provider key a new account with this email would be pinned to (its domain's, else password). */
export async function pinForNewAccount(db: Db, organizationId: string, email: string): Promise<string | null> {
  const r = await db.query<{ key: string | null }>(
    `SELECT COALESCE(
       (SELECT p.provider_key FROM sign_in_providers p
         WHERE p.id = (core_sign_in_domain_for($1::uuid, $2)).provider_id),
       'credential') AS key`,
    [organizationId, email],
  )
  return r.rows[0]?.key ?? null
}

// ---------------------------------------------------------------------------
// Throttle

export type ThrottleKeys = { orgId: string; emailKey: string | null; addressKey: string | null }

function hmac(secret: string, kind: string, value: string): string {
  return createHmac('sha256', secret).update(`aegis.sign-in-throttle:${kind}:${value}`).digest('base64url')
}

/**
 * The throttle keys of an attempt: HMACs of core's normalised email and
 * address (IPv6 to its /64). Null when the organization does not exist yet
 * (first run) or there is nothing to key.
 */
export async function throttleKeys(
  db: Db,
  secret: string,
  email: string | null | undefined,
  address: string | null | undefined,
): Promise<ThrottleKeys | null> {
  const r = await db.query<{ org: string | null; email: string | null; address: string | null }>(
    `SELECT (SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1) AS org,
            core_normalize_email($1) AS email, core_normalize_address($2) AS address`,
    [email || null, address || null],
  )
  const row = r.rows[0]
  if (!row?.org) return null
  const emailKey = row.email ? hmac(secret, 'email', row.email) : null
  const addressKey = row.address ? hmac(secret, 'address', row.address) : null
  if (!emailKey && !addressKey) return null
  return { orgId: row.org, emailKey, addressKey }
}

/**
 * One sign-in attempt (core_sign_in_attempt), made on its own before the
 * credential is checked: in one statement core answers and counts it, so
 * parallel guesses wait for each other. `wait` > 0 with `secondFactorOnly`
 * false: refuse now (429), not counted. `wait` 0: go ahead, already counted
 * (a success clears it, recordSuccess). `secondFactorOnly`: only this email's
 * count from every address holds it back, at an address not known for the
 * email; go ahead only to a sign-in that completes with a second factor,
 * else answer exactly as for a wait (`wait` is the email's wait).
 */
export type SignInAttempt = { wait: number; secondFactorOnly: boolean }

export async function signInAttempt(db: Db, keys: ThrottleKeys): Promise<SignInAttempt> {
  const r = await db.query<{ wait: number | null; second_factor_only: boolean | null }>(
    `SELECT ceil(extract(epoch FROM a.retry_after - now()))::int AS wait, a.second_factor_only
       FROM core_sign_in_attempt($1::uuid, $2, $3) a`,
    [keys.orgId, keys.emailKey, keys.addressKey],
  )
  const row = r.rows[0]
  // A wait that ran out between core's answer and now still answers as one.
  return { wait: row?.wait == null ? 0 : Math.max(1, row.wait), secondFactorOnly: row?.second_factor_only === true }
}

export async function recordSuccess(db: Db, keys: ThrottleKeys): Promise<void> {
  await db.query('SELECT core_record_sign_in_success($1::uuid, $2, $3)', [keys.orgId, keys.emailKey, keys.addressKey])
}

// ---------------------------------------------------------------------------
// Devices

/** "Firefox on Windows", "Safari on iPhone"; null when the agent says nothing useful. */
export function deviceLabel(userAgent: string | null | undefined): string | null {
  const ua = (userAgent ?? '').trim()
  if (!ua) return null
  const os =
    /iPhone/.test(ua) ? 'iPhone'
      : /iPad/.test(ua) ? 'iPad'
        : /Android/.test(ua) ? 'Android'
          : /Windows/.test(ua) ? 'Windows'
            : /Mac OS X|Macintosh/.test(ua) ? 'Mac'
              : /CrOS/.test(ua) ? 'ChromeOS'
                : /Linux/.test(ua) ? 'Linux'
                  : null
  const browser =
    /Edg\//.test(ua) ? 'Edge'
      : /OPR\/|Opera/.test(ua) ? 'Opera'
        : /Firefox\/|FxiOS/.test(ua) ? 'Firefox'
          : /Chrome\/|CriOS/.test(ua) ? 'Chrome'
            : /Safari\//.test(ua) ? 'Safari'
              : /curl\//i.test(ua) ? 'curl'
                : null
  if (browser && os) return `${browser} on ${os}`
  return browser ?? os ?? ua.slice(0, 60)
}

/**
 * The rough place of a request, when a proxy in front of Aegis says it (a
 * country code header). Aegis looks nothing up itself; null otherwise.
 */
export function roughLocation(headers: Headers | null | undefined): string | null {
  if (!headers) return null
  const country =
    headers.get('cf-ipcountry') || headers.get('x-vercel-ip-country') || headers.get('x-country-code') || ''
  const code = country.trim().toUpperCase()
  return /^[A-Z]{2}$/.test(code) && code !== 'XX' ? code : null
}

/** The header Aegis sets (and overwrites) with the address it trusts; Better Auth's limiter reads it too. */
export const CLIENT_ADDRESS_HEADER = 'x-aegis-client-ip'

/**
 * The caller's address, as the proxies Aegis trusts saw it. Each trusted
 * proxy appends the address it received the request from to
 * X-Forwarded-For, so the entry AEGIS_TRUSTED_PROXY_HOPS from the right is
 * the one the outermost trusted proxy wrote (default 1: the bundled nginx).
 * Entries to the left of it are whatever the caller sent and are never used.
 * Null when the request did not pass through that many proxies. Used for
 * the sign-in throttle and Better Auth's rate limit (CLIENT_ADDRESS_HEADER).
 */
export function clientAddress(headers: Headers | null | undefined, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!headers) return null
  const hops = Number.parseInt(env.AEGIS_TRUSTED_PROXY_HOPS ?? '1', 10)
  if (!Number.isInteger(hops) || hops < 1) return null
  const entries = (headers.get('x-forwarded-for') ?? '').split(',').map(e => e.trim()).filter(Boolean)
  if (entries.length < hops) return null
  return entries[entries.length - hops] || null
}

/** The address for the throttle: the one the auth route set, else worked out from the headers. */
export function requestAddress(headers: Headers | null | undefined): string | null {
  if (!headers) return null
  return headers.get(CLIENT_ADDRESS_HEADER) || clientAddress(headers)
}

// ---------------------------------------------------------------------------
// Touch

const lastTouch = new Map<string, number>()

/**
 * Marks a session active (core_touch_session writes at most once a minute;
 * this also skips the query when this process touched it in the last
 * minute). Never fails a request.
 */
export async function touchSession(db: Db, sessionId: string | null | undefined): Promise<void> {
  if (!sessionId) return
  const now = Date.now()
  const prev = lastTouch.get(sessionId)
  if (prev !== undefined && now - prev < 60_000) return
  lastTouch.set(sessionId, now)
  if (lastTouch.size > 10_000) {
    for (const [k, t] of lastTouch) if (now - t > 60_000) lastTouch.delete(k)
  }
  try {
    await db.query('SELECT core_touch_session($1)', [sessionId])
  } catch (err) {
    console.error('[sign-in] could not mark the session active:', err)
  }
}

// ---------------------------------------------------------------------------
// Providers

/** Whether Google sign-in is configured for this install (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET). */
export function googleConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env.GOOGLE_CLIENT_ID?.trim() && !!env.GOOGLE_CLIENT_SECRET?.trim()
}

/**
 * Google as a core provider (0.7.1: the one `social_google` row, key
 * 'google', serves internal and external domain rules). Only when Google is
 * configured (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET):
 *
 * - the provider row is made if missing (an existing row is left as an
 *   administrator set it; core's upgrade made it on an install that had
 *   accounts signing in with Google alone, and pinned those to it);
 * - each organization domain gets an internal rule pinning NEW accounts of
 *   that domain to Google, with member as the default role. A domain that
 *   already has a rule keeps it, and a personal-email domain (gmail.com, ...)
 *   never gets one (core refuses it as internal).
 *
 * Also when an administrator adds an organization domain. Accounts that
 * exist already keep their pin (a password account stays on
 * password, the setup owner included), so this never locks anyone out. Runs
 * at startup and at setup; running it again changes nothing.
 */
export async function ensureGoogleProvider(db: Db, orgId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!googleConfigured(env)) return
  await db.query(`SELECT set_config('obilabs.core_seed', 'on', true)`)
  try {
    await db.query(
      `INSERT INTO sign_in_providers (organization_id, kind, name)
       VALUES ($1, 'social_google', 'Google')
       ON CONFLICT (organization_id, provider_key) DO NOTHING`,
      [orgId],
    )
    // Before setup there are no roles yet: setup runs this again.
    await db.query(
      `INSERT INTO sign_in_domains (organization_id, domain, audience, provider_id, default_role_id)
       SELECT $1, lower(od.domain), 'internal', p.id, core_member_role($1)
         FROM organization_domains od
         JOIN sign_in_providers p ON p.organization_id = $1 AND p.provider_key = 'google'
        WHERE od.organization_id = $1
          AND od.domain_type = 'internal'
          AND core_member_role($1) IS NOT NULL
          AND NOT core_is_personal_email_domain(lower(od.domain))
          AND lower(od.domain) ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,62}$'
       ON CONFLICT (organization_id, domain) DO NOTHING`,
      [orgId],
    )
  } finally {
    await db.query(`SELECT set_config('obilabs.core_seed', 'off', true)`)
  }
}

/** The organization domains whose new accounts sign in with Google (for the sign-up page). */
export async function googleSignUpDomains(db: Db, orgId: string): Promise<string[]> {
  const r = await db.query<{ domain: string }>(
    `SELECT d.domain FROM sign_in_domains d JOIN sign_in_providers p ON p.id = d.provider_id
      WHERE d.organization_id = $1 AND p.provider_key = 'google' AND p.enabled AND d.domain <> '*'
      ORDER BY d.domain`,
    [orgId],
  )
  return r.rows.map(x => x.domain)
}

/** What Google's ID token says about the person (the claims Aegis reads). */
export type GoogleProfile = { email?: unknown; email_verified?: unknown; hd?: unknown }

/**
 * Whether a Google sign-in is refused before anyone is signed in (core
 * README, adoption step 9). Aegis takes Google Workspace accounts only, of
 * the email's own domain: the ID token's hosted domain (`hd`) must equal the
 * email's domain and the email must be verified, for every Google sign-in.
 * Otherwise anyone could make a Google account with a work address and be
 * taken for staff. A personal Gmail address is refused. An internal domain
 * rule covers its exact domain only: an address at a subdomain the rule
 * would also cover is refused, so nobody becomes staff by a subdomain the
 * organization never named (an administrator adds the subdomain itself).
 */
export async function googleProfileRefused(db: Db, orgId: string | null, profile: GoogleProfile): Promise<boolean> {
  const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : ''
  const domain = email.split('@')[1] ?? ''
  const hd = typeof profile.hd === 'string' ? profile.hd.trim().toLowerCase() : ''
  if (!email || !domain || !hd || hd !== domain || profile.email_verified !== true) return true
  if (domain === 'gmail.com' || domain === 'googlemail.com') return true
  if (!orgId) return false
  const r = await db.query<{ audience: string | null; domain: string | null }>(
    `SELECT (core_sign_in_domain_for($1::uuid, $2)).audience AS audience,
            (core_sign_in_domain_for($1::uuid, $2)).domain AS domain`,
    [orgId, email],
  )
  const rule = r.rows[0]
  return rule?.audience === 'internal' && rule.domain !== domain
}
