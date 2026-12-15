import { betterAuth } from 'better-auth'
import type { GoogleProfile } from 'better-auth/social-providers'
import { buildTrustedOrigins } from '@/lib/trusted-origins'
import { twoFactor, bearer, emailOTP } from 'better-auth/plugins'
import { passkey } from '@better-auth/passkey'
import { passkeyRpId, passkeyOrigin } from '@/lib/passkey-config'
import { createAuthMiddleware, APIError, getSessionFromCtx } from 'better-auth/api'
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { Pool } from 'pg'
import { PostgresDialect } from 'kysely'
import { logAuthEvent } from '@/lib/audit'
import { isSessionBlocked } from '@/lib/account-status'
import { recordSignIn } from '@/lib/last-sign-in'
import { completeSignup, prepareNewAccount } from '@/lib/new-account'
import { grantSignupDefaultRole } from '@/lib/role-store'
import {
  CLIENT_ADDRESS_HEADER,
  EMAIL_CODE_REFUSAL,
  PASSWORD_REFUSAL,
  PRODUCT,
  SIGN_IN_REFUSED,
  accountIdForEmail,
  deviceLabel,
  googleConfigured,
  googleProfileRefused,
  googleSignUpDomains,
  pinForNewAccount,
  pinnedProviderKey,
  recordSuccess,
  requestAddress,
  roughLocation,
  signInAttempt,
  signInMethodFor,
  signInRefusal,
  throttleKeys,
  touchSession,
} from '@/lib/sign-in'
import { alertRecoveryActivity, holdsRecovery, withoutRecoverySessions } from '@/lib/recovery'
import { PASSKEY_SCHEMA, TWO_FACTOR_SCHEMA } from '@/lib/auth-plugin-schema'
import { emailOtpUnavailableMessage } from '@/lib/email-otp-policy'
import { resolveSecret } from '@/lib/secret-bootstrap'
import { setupTokenFromHeaders, verifySetupToken } from '@/lib/first-run-token'
import {
  changePasswordBody,
  isAuthErrorResult,
  isTwoFactorAuditPath,
  twoFactorAuditEvent,
} from '@/lib/two-factor-audit'

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
})

// Env wins; otherwise a persisted/auto-generated secret so sessions survive
// restarts on a minimal .env. Better Auth would otherwise mint a NEW secret
// every boot when BETTER_AUTH_SECRET is unset, invalidating all sessions
// (spec: zero-config-secret-bootstrap). It also keys the sign-in throttle.
const authSecret = resolveSecret('BETTER_AUTH_SECRET')

/**
 * Audit dedup. Better Auth's hooks.after fires twice for some auth paths
 * (likely the endpoint POST + an implicit follow-up). The 2026-04-26
 * regression suite caught duplicate audit rows landing 0.003-0.018s apart
 * for every signin/signout. Track the last emit time per (path + sessionId)
 * key and skip if we just emitted within DEDUP_WINDOW_MS. Map self-prunes
 * old entries lazily; size cap keeps memory bounded.
 */
const DEDUP_WINDOW_MS = 5_000
const DEDUP_MAX_ENTRIES = 10_000
const recentAuthEvents = new Map<string, number>()

function shouldEmitAuthEvent(action: string, sessionId: string | null | undefined): boolean {
  if (!sessionId) return true // can't dedupe without a key — emit
  const key = `${action}:${sessionId}`
  const now = Date.now()
  const prev = recentAuthEvents.get(key)
  if (prev !== undefined && now - prev < DEDUP_WINDOW_MS) {
    return false
  }
  recentAuthEvents.set(key, now)
  // Lazy prune: if the map grows too large, drop the oldest entries.
  if (recentAuthEvents.size > DEDUP_MAX_ENTRIES) {
    const cutoff = now - DEDUP_WINDOW_MS
    for (const [k, t] of recentAuthEvents) {
      if (t < cutoff) recentAuthEvents.delete(k)
    }
  }
  return true
}

export const auth = betterAuth({
  appName: 'Aegis',
  // No Better Auth transactions: the database hooks below check the new
  // account and session through this pool (core's SQL functions), which
  // cannot see rows inside an open Better Auth transaction.
  database: { dialect: new PostgresDialect({ pool }), type: 'postgres', transaction: false },

  secret: authSecret,

  // Every sign-in method creates a session, so both rules live here:
  // before: no new session for an account an administrator deactivated or a
  // cascade revoke disabled (lib/account-status.ts);
  // after: Settings > Users "Last login" (lib/last-sign-in.ts).
  //
  // Better Auth's user model is the core `accounts` table and every account
  // belongs to a person: user.create.before makes the person (and, on first
  // run, the organization) and refuses a sign-up the signup rules do not
  // allow, whatever the method (lib/new-account.ts); user.create.after gives
  // the new account the member role.
  //
  // A session is a device (core 0.7.0): it names its product, client kind
  // and sign-in method, and core refuses one whose method is not the
  // account's pinned one (lib/sign-in.ts). The first-factor session of an
  // account with two-factor on is marked pending, so it counts towards
  // nothing and is really deleted when the two-factor plugin drops it.
  databaseHooks: {
    session: {
      create: {
        before: async (session, ctx) => {
          const accountId = session.userId
          const path = ctx?.path ?? null
          const method = signInMethodFor(path, ctx?.params as { id?: string } | undefined, ctx?.body)
          if (!method) throw refusedFor(path)
          if ((await signInRefusal(pool, accountId, method)) || (await isSessionBlocked(pool, accountId))) {
            throw refusedFor(path)
          }
          const pending = path === '/sign-in/email' && ctx ? await awaitsSecondFactor(ctx, accountId) : false
          const headers = ctx?.request?.headers ?? ctx?.headers ?? null
          return {
            data: {
              ...session,
              product: PRODUCT,
              clientKind: 'web',
              signInMethod: method,
              pendingSecondFactor: pending,
              secondFactor: pending ? null : secondFactorFor(path, ctx),
              deviceLabel: deviceLabel(session.userAgent),
              location: roughLocation(headers),
            },
          }
        },
        after: async (session) => {
          const pending = (session as { pendingSecondFactor?: boolean }).pendingSecondFactor
          if (!pending) await recordSignIn(pool, session)
          // Core audits every recovery session (started at the password,
          // complete after the second factor); every owner and admin is told.
          if (session.userId && (await holdsRecovery(pool, session.userId))) await alertRecoveryActivity(pool)
        },
      },
    },
    user: {
      create: {
        before: async (user, ctx) => {
          // An account is pinned when it is made (core): a sign-up must use
          // the method its email domain pins to. Checked before anything is
          // written, so a refused sign-up leaves no account or person behind
          // (a password sign-up at a Google domain would otherwise block the
          // real person's Google sign-in).
          const method = signInMethodFor(ctx?.path, ctx?.params as { id?: string } | undefined, ctx?.body)
          const org = await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
          if (method && org.rows[0]) {
            const pin = await pinForNewAccount(pool, org.rows[0].id, user.email)
            if (pin !== method) throw linkRefused()
          }
          const prepared = await prepareNewAccount(pool, user, ctx?.path ?? null, isSelfSignupPermitted)
          if (!prepared.ok) {
            // Google's callback sends a coded refusal to /signin with the one
            // message every refused Google sign-in gets; the sign-up form
            // shows the reason.
            if (ctx?.path?.startsWith('/callback/')) throw linkRefused()
            throw new APIError('FORBIDDEN', { message: prepared.message })
          }
          return { data: { ...user, ...prepared.fields } }
        },
        // The account now exists: a self-signup gets its email domain's
        // default role (member without a rule), and nothing more
        // (lib/role-store.ts grantSignupDefaultRole).
        after: async (user) => {
          const accountId = (user as { id: string }).id
          await completeSignup(pool, accountId)
          await grantSignupDefaultRole(pool, accountId)
        },
      },
    },
    // A library link is only ever for the account's pinned provider (core
    // refuses the rest); say so plainly instead of failing in the database.
    account: {
      create: {
        before: async (link) => {
          const l = link as { userId?: string; providerId?: string }
          if (!l.userId || !l.providerId) return
          const pinned = await pinnedProviderKey(pool, l.userId)
          if (pinned && pinned !== l.providerId) throw linkRefused()
          // One identity per provider: a second Google identity with the same
          // email (a reused address, a lapsed domain) is never linked to the
          // account by matching email. An administrator re-links on purpose.
          const existing = await pool.query(
            `SELECT 1 FROM auth_accounts WHERE account_id = $1 AND provider_id = $2 LIMIT 1`,
            [l.userId, l.providerId],
          )
          if (existing.rows.length > 0) throw linkRefused()
        },
      },
      // Every password Better Auth removes is audited. An email-code sign-in
      // by an account whose email is not verified yet verifies it and, as
      // Better Auth 1.7 does, removes its earlier password and ends its
      // other sessions; the person sets a new one with a reset code.
      delete: {
        after: async (link, ctx) => {
          const l = link as { userId?: string; providerId?: string }
          if (l.providerId !== 'credential' || !l.userId) return
          const headers = ctx?.request?.headers ?? ctx?.headers ?? null
          logAuthEvent({
            userId: l.userId,
            action: 'auth.password.remove',
            method: ctx?.path === '/sign-in/email-otp' ? 'otp_sign-in' : 'password',
            actorIp: requestAddress(headers),
            success: true,
            userAgent: headers?.get('user-agent') ?? null,
            metadata: { path: ctx?.path ?? null },
          })
        },
      },
    },
  },

  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
  },

  // Google only when it is configured. The web app signs in through
  // Google's redirect only; an ID token posted to /sign-in/social is refused.
  socialProviders: !googleConfigured() ? {} : {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
      disableIdTokenSignIn: true,
      scope: ['openid', 'email', 'profile'],
      // Read the ID token here (not in a profile mapper) so a refused
      // account ends in Better Auth's error redirect (no user info), the same
      // place as every other refused Google sign-in, before anyone is
      // signed in or created (core README, adoption step 9).
      getUserInfo: async (token) => {
        if (!token.idToken) return null
        const claims = idTokenClaims(token.idToken)
        const org = await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
        if (await googleProfileRefused(pool, org.rows[0]?.id ?? null, claims)) return null
        // The account key is Google's `sub`, read from `data` (Better
        // Auth's Google accountSubject); the mapped user carries no id.
        return {
          user: {
            name: typeof claims.name === 'string' ? claims.name : '',
            email: String(claims.email).toLowerCase(),
            image: typeof claims.picture === 'string' ? claims.picture : undefined,
            emailVerified: claims.email_verified === true,
          },
          data: claims as unknown as GoogleProfile,
        }
      },
    },
  },

  // Table and column names: the core sign-in tables (accounts, auth_accounts,
  // auth_sessions, auth_verifications, two_factor, passkeys), uuid ids.
  user: {
    modelName: 'accounts',
    fields: {
      emailVerified: 'email_verified',
      image: 'photo_url',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
    additionalFields: {
      organizationId: { type: 'string', fieldName: 'organization_id', required: false, input: false },
      personId: { type: 'string', fieldName: 'person_id', required: false, input: false },
      status: { type: 'string', required: false, input: false },
      // Set by core's insert trigger (the domain's sign-in method), never
      // by Better Auth; declared so its schema check knows the column.
      signInProviderId: { type: 'string', fieldName: 'sign_in_provider_id', required: false, input: false, returned: false },
    },
  },

  account: {
    modelName: 'auth_accounts',
    fields: {
      userId: 'account_id',
      accountId: 'provider_account_id',
      providerId: 'provider_id',
      accessToken: 'access_token',
      refreshToken: 'refresh_token',
      idToken: 'id_token',
      accessTokenExpiresAt: 'access_token_expires_at',
      refreshTokenExpiresAt: 'refresh_token_expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
    accountLinking: {
      enabled: true,
      trustedProviders: ['google'],
    },
  },

  verification: {
    modelName: 'auth_verifications',
    fields: {
      expiresAt: 'expires_at',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
  },

  plugins: [
    twoFactor({
      issuer: 'Aegis Portal',
      totpOptions: {
        period: 30,
        digits: 6,
      },
      schema: TWO_FACTOR_SCHEMA,
    }),
    // Passkeys (fingerprint, face, device PIN or security key), in the core
    // `passkeys` table; the site name and origin from lib/passkey-config.ts.
    passkey({
      rpName: 'Aegis',
      rpID: passkeyRpId(),
      origin: passkeyOrigin(),
      schema: PASSKEY_SCHEMA,
    }),
    // Only signed bearer tokens (the set-auth-token value): a bare session
    // token is never accepted.
    bearer({ requireSignature: true }),
    emailOTP({
      sendVerificationOTP: async ({ email, otp, type }) => {
        const { queueEmail } = await import('@/lib/email-queue')
        // Fail-loud for user-facing flows (design D7): password reset and
        // sign-in by email code require a working email path. Signup
        // verification is queued unconditionally — the user has already
        // proven control via password/session, so the email is a nicety
        // not a gate. Worker logs unsendable attempts to email_attempts.
        // Password reset and sign-in by code cannot work without email
        // (lib/email-otp-policy.ts): say so now rather than "Code sent".
        // A sign-in code goes only to an account that may sign in by email
        // code (pinned to password, active). The reply is the one an unknown
        // email gets, so it tells nobody which emails have accounts.
        if (type === 'sign-in') {
          const accountId = await accountIdForEmail(pool, email)
          if (!accountId || (await signInRefusal(pool, accountId, 'email-code'))) return
        }
        // A password reset code likewise only for an account that signs in
        // with a password.
        if (type === 'forget-password') {
          const accountId = await accountIdForEmail(pool, email)
          if (!accountId || (await pinnedProviderKey(pool, accountId)) !== 'credential') return
          // Never for the emergency account: an owner replaces it instead.
          if (await holdsRecovery(pool, accountId)) return
        }
        if (type === 'forget-password' || type === 'sign-in') {
          const { isEmailConfigured } = await import('@/lib/email-settings')
          const unavailable = emailOtpUnavailableMessage(type, await isEmailConfigured())
          if (unavailable) {
            throw new APIError('BAD_REQUEST', { message: unavailable, code: 'EMAIL_NOT_CONFIGURED' })
          }
        }
        const subjects: Record<string, string> = {
          'sign-in': 'Your Aegis Login Code',
          'email-verification': 'Verify Your Email — Aegis',
          'forget-password': 'Password Reset Code — Aegis',
        }
        await queueEmail({
          to: email,
          subject: subjects[type] || 'Your Aegis Code',
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 400px; margin: 0 auto; padding: 20px;">
              <div style="background: linear-gradient(135deg, #10b981 0%, #059669 100%); padding: 20px; border-radius: 8px 8px 0 0; text-align: center;">
                <h1 style="color: white; margin: 0; font-size: 20px;">Aegis</h1>
              </div>
              <div style="background: #f9fafb; padding: 30px 20px; border: 1px solid #e5e7eb; border-top: none; border-radius: 0 0 8px 8px; text-align: center;">
                <p style="margin: 0 0 10px; color: #374151;">Your verification code is:</p>
                <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #111827; padding: 15px; background: white; border-radius: 8px; border: 2px dashed #d1d5db; margin: 10px 0;">
                  ${otp}
                </div>
                <p style="margin: 15px 0 0; color: #6b7280; font-size: 13px;">
                  This code expires in 5 minutes. Do not share it with anyone.
                </p>
              </div>
            </div>
          `,
          type: 'system',
          priority: 'critical',
        })
      },
      otpLength: 6,
      expiresIn: 300, // 5 minutes
      disableSignUp: true, // Only existing users can sign in with OTP
    }),
  ],

  rateLimit: {
    window: 60,
    max: 100,
    customRules: {
      '/sign-in/email': { window: 60, max: 5 },
      '/sign-up/email': { window: 60, max: 3 },
      '/forgot-password': { window: 300, max: 3 },
    },
  },

  // Auth-foundations Phase 1 D8: every credential lifecycle event flows
  // through logAuthEvent. Per-endpoint switch covers signin/signup/signout,
  // OTP send + verify, and password reset completion.
  //
  // Success determination: `typeof returned.status === 'number' && status < 400`.
  // Earlier `!returned?.status || status < 400` was buggy — when the request
  // errored before returning a structured response (e.g., CSRF rejection on
  // /sign-out), `returned.status` is undefined, `!undefined` is true, so the
  // hook falsely recorded success and wrote a logout audit row even on the
  // 403. Fixed 2026-04-26 by treating undefined-status as failure.
  //
  // Duplicate emit: hooks.after fires twice per signin/signout (caught by the
  // 2026-04-26 regression suite). Mitigated via shouldEmitAuthEvent's per-
  // (action, sessionId) dedup window.
  // /sign-out audit lives in app/api/auth/[...all]/route.ts — by hooks.after
  // Better Auth has already cleared the session row, and the hooks.before
  // ctx.context.session is the framework's session-config, not the runtime
  // user-session. The catch-all route can call auth.api.getSession() with
  // the request headers to capture user info before the endpoint runs.
  hooks: {
    // unified-auth-bootstrap D2: server-side signup gate. Self-registration is
    // only permitted at first-run (empty user table) or for allowlisted email
    // domains once an owner exists. This is the enforcement point — the login
    // page's create-account link (signup-status) is UX only and never trusted.
    before: createAuthMiddleware(async (ctx) => {
      // The emergency account changes nothing about itself (password,
      // backup codes, passkeys, name, sessions): its session reaches only
      // reading the session and signing out here, and its three powers in
      // /api/v1/recovery. An owner replaces it instead (lib/recovery.ts).
      if (!RECOVERY_SESSION_PATHS.has(ctx.path) && !ctx.path.startsWith('/sign-in/') && !ctx.path.startsWith('/callback/')) {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        if (session?.user?.id && (await holdsRecovery(pool, session.user.id))) {
          throw new APIError('FORBIDDEN', {
            message: 'The emergency account cannot change itself. An owner replaces it on Settings > Emergency access.',
          })
        }
      }
      // Changing your own password signs out your other sessions; the
      // current one is kept. Not left to the request to ask for.
      if (ctx.path === '/change-password') {
        return { context: { body: changePasswordBody(ctx.body) } }
      }
      // Password and email-code sign-in: one throttle attempt first (core
      // 0.8.0: answered and counted at once, so parallel guesses wait for
      // each other), then core's refusal, before Better Auth checks the
      // credential. A refusal reads exactly like a wrong password or code,
      // so it never tells which emails have accounts (lib/sign-in.ts).
      if (ctx.path === '/sign-in/email' || ctx.path === '/sign-in/email-otp') {
        const body = (ctx.body || {}) as Record<string, unknown>
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
        const password = typeof body.password === 'string' ? body.password : ''
        const method = ctx.path === '/sign-in/email' ? 'credential' : 'email-code'
        const keys = await throttleKeys(pool, authSecret, email, requestAddress(ctx.request?.headers ?? ctx.headers))
        const attempt = keys ? await signInAttempt(pool, keys) : { wait: 0, secondFactorOnly: false }
        if (attempt.wait > 0 && !attempt.secondFactorOnly) throw tooManyAttempts(attempt.wait)
        const accountId = email ? await accountIdForEmail(pool, email) : null
        // Only this email's count from every address holds the attempt back:
        // it goes ahead only to a sign-in that completes with a second
        // factor (password and code). Anything else answers exactly as a
        // wait does, right password or not.
        if (attempt.secondFactorOnly) {
          // An unknown email does the same hash work as a known one, so the
          // answer's timing does not tell them apart.
          if (method === 'credential' && !accountId) await ctx.context.password.hash(password)
          if (method !== 'credential' || !accountId || !(await passwordOpensSecondFactor(ctx, accountId, password))) {
            throw tooManyAttempts(attempt.wait)
          }
        }
        // A sign-in code by email is a single factor: with two-factor on, the
        // account signs in with password and code, or with a passkey. Refused
        // like any other, so it never tells which accounts have two-factor.
        const refused = !!accountId && (
          !!(await signInRefusal(pool, accountId, method)) ||
          (method === 'email-code' && (await hasTwoFactorOn(email)))
        )
        if (refused) {
          // As long as a wrong password takes: the same hash work, so the
          // answer's timing does not tell an account that is refused.
          if (method === 'credential') await ctx.context.password.hash(password)
          throw refusedFor(ctx.path)
        }
        // The emergency account always gives its code: a device trusted
        // earlier is forgotten before the password is checked.
        if (accountId && method === 'credential' && (await holdsRecovery(pool, accountId))) {
          await forgetTrustedDevices(accountId)
        }
        return
      }
      // Password reset by email code, and the code checks and requests that
      // lead to it, take a throttle attempt too (keyed by email and address).
      // None completes with a second factor, so a second-factor-only answer
      // is a wait here.
      if (OTP_THROTTLED_PATHS.has(ctx.path)) {
        const body = (ctx.body || {}) as Record<string, unknown>
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
        const keys = await throttleKeys(pool, authSecret, email, requestAddress(ctx.request?.headers ?? ctx.headers))
        const attempt = keys ? await signInAttempt(pool, keys) : { wait: 0, secondFactorOnly: false }
        if (attempt.wait > 0) throw tooManyAttempts(attempt.wait)
        // The emergency account's password is never reset by email code
        // (no code is sent to it either): refused like a wrong code.
        if ((ctx.path === '/email-otp/reset-password' || ctx.path === '/email-otp/check-verification-otp') && email) {
          const accountId = await accountIdForEmail(pool, email)
          if (accountId && (await holdsRecovery(pool, accountId))) {
            throw new APIError('BAD_REQUEST', { message: 'Invalid OTP', code: 'INVALID_OTP' })
          }
        }
        return
      }
      // A passkey is for an account that signs in with a password; an account
      // pinned to an outside provider uses that provider's own second factors.
      if (ctx.path === '/passkey/generate-register-options' || ctx.path === '/passkey/verify-registration') {
        const session = await getSessionFromCtx(ctx).catch(() => null)
        const accountId = session?.user?.id
        if (accountId && (await pinnedProviderKey(pool, accountId)) !== 'credential') {
          throw new APIError('FORBIDDEN', {
            message: 'Passkeys are for accounts that sign in with a password. Your organization’s sign-in provider keeps your other sign-in methods.',
          })
        }
        return
      }
      if (ctx.path !== '/sign-up/email') return
      // First-run claim: while no account exists, the first sign-up must
      // present the one-time setup token from the server log / data volume
      // (lib/first-run-token.ts). Stops whoever reaches a fresh instance first
      // from claiming it.
      if (await hasNoUsers()) {
        const presented =
          setupTokenFromHeaders(ctx.headers) ?? setupTokenFromHeaders(ctx.request?.headers)
        if (!verifySetupToken(presented)) {
          throw new APIError('FORBIDDEN', {
            message:
              "A valid setup token is required. Find it in the server log: docker compose logs aegis | grep 'setup token'",
          })
        }
      }
      const body = (ctx.body || {}) as Record<string, unknown>
      const email = typeof body.email === 'string' ? body.email : ''
      if (!email || !(await isSelfSignupPermitted(email))) {
        throw new APIError('FORBIDDEN', {
          message: 'Self-registration is closed. Ask an administrator for an invite.',
        })
      }
      // A domain whose new accounts sign in with Google (core's domain rule)
      // takes no password sign-up; refused before anything is written.
      const org = await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
      if (org.rows[0] && (await pinForNewAccount(pool, org.rows[0].id, email)) !== 'credential') {
        throw new APIError('FORBIDDEN', { message: SIGN_IN_REFUSED })
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      try {
        const path = ctx.path
        // (Removed dev debug log line that printed `returned` payloads.)
        const ip = requestAddress(ctx.request?.headers ?? ctx.headers)
        const ua = ctx.request?.headers?.get('user-agent') || null
        // Better Auth's `ctx.context.returned` is the response BODY (not a
        // status wrapper). Successful endpoints return shapes like
        // `{user, token, redirect}` (signin) or `{success: true}` (signout);
        // rejected requests (CSRF / bad media type) return `{code, message}`.
        // We use signal-per-event below — `newSession` for signins,
        // `returned.success === true` for ack-style endpoints, and explicit
        // error-shape detection elsewhere.
        const returned = ctx.context.returned as Record<string, unknown> | undefined
        const isErrorShape = isAuthErrorResult(returned)
        const body = (ctx.body || {}) as Record<string, unknown>
        const email = typeof body.email === 'string' ? body.email : undefined
        const newSession = ctx.context.newSession as { user?: { email?: string; id?: string }; session?: { id?: string } } | undefined
        const oldSession = ctx.context.session as { session?: { id?: string }; user?: { email?: string; id?: string } } | undefined
        const sessionEmail = newSession?.user?.email
        const sessionUserId = newSession?.user?.id
        const sessionIdForDedup = newSession?.session?.id ?? oldSession?.session?.id ?? null

        // A right reset code (or code check) clears the attempts; a wrong
        // one was counted when it was made (hooks.before).
        if (path === '/email-otp/reset-password' || path === '/email-otp/check-verification-otp') {
          const keys = await throttleKeys(pool, authSecret, email ?? '', ip)
          if (keys && !isErrorShape && returned) await recordSuccess(pool, keys)
          return
        }

        // A session in use is marked active (at most once a minute).
        if (path === '/get-session') {
          const s = returned as { session?: { id?: string } } | null | undefined
          await touchSession(pool, s?.session?.id)
          return
        }

        // Two-factor and passkeys: every change, every code tried, every
        // sign-in they complete (lib/two-factor-audit.ts decides which row).
        if (isTwoFactorAuditPath(path)) {
          // A code that completes a sign-in comes with the two-factor cookie
          // Better Auth set after the password; it names the person.
          const twoFactorCookie = ctx.context.createAuthCookie('two_factor').name
          const pendingId = (await ctx.getSignedCookie(twoFactorCookie, ctx.context.secret).catch(() => null)) || null
          let pendingUserId: string | undefined
          if (pendingId) {
            const v = await ctx.context.internalAdapter.findVerificationValue(pendingId).catch(() => null)
            pendingUserId = v?.value
          }
          const signingIn = !!pendingId
          const event = twoFactorAuditEvent(path, { failed: isErrorShape || !returned, signingIn })
          const actorId = sessionUserId ?? oldSession?.user?.id ?? pendingUserId
          const actorEmail = sessionEmail ?? oldSession?.user?.email
          // The second factor completed a password sign-in: the throttle
          // forgets this email's failures.
          if (signingIn && sessionUserId && !isErrorShape && sessionEmail) {
            const keys = await throttleKeys(pool, authSecret, sessionEmail, ip)
            if (keys) await recordSuccess(pool, keys)
          }
          // Failures are never deduplicated: each wrong code is its own row.
          if (event.success && !shouldEmitAuthEvent(event.action, sessionIdForDedup ?? actorId ?? null)) return
          logAuthEvent({
            email: actorEmail,
            userId: actorId,
            action: event.action,
            method: event.method,
            actorIp: ip,
            success: event.success,
            userAgent: ua,
          })
          return
        }

        switch (path) {
          case '/sign-in/email':
          case '/sign-in/social': {
            // Password right and two-factor on: the two-factor plugin's own
            // after-hook (which runs after this one) drops the session and
            // asks for a code. Not a failure, not a sign-in yet. A device the
            // person chose to trust skips the code.
            const cookieHeader = ctx.request?.headers?.get('cookie') ?? ''
            const challenged =
              returned?.twoFactorRedirect === true ||
              ((newSession?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled === true &&
                !/(^|;\s*)[\w.-]*trust_device=/.test(cookieHeader))
            if (path === '/sign-in/email' && !isErrorShape && challenged) {
              if (!shouldEmitAuthEvent('auth.two_factor.challenge', email ?? null)) break
              logAuthEvent({
                email,
                action: 'auth.two_factor.challenge',
                method: 'email',
                actorIp: ip,
                success: true,
                userAgent: ua,
              })
              break
            }
            // Signin success signal: newSession populated AND no error shape.
            const success = !!sessionUserId && !isErrorShape
            if (path === '/sign-in/email' && success) {
              const keys = await throttleKeys(pool, authSecret, sessionEmail || email, ip)
              if (keys) await recordSuccess(pool, keys)
            }
            const action = success ? 'auth.sign_in' : 'auth.sign_in.failure'
            if (!shouldEmitAuthEvent(action, sessionIdForDedup ?? email ?? null)) break
            logAuthEvent({
              email: sessionEmail || email,
              userId: sessionUserId,
              action,
              method: path === '/sign-in/social' ? 'google' : 'email',
              actorIp: ip,
              success,
              userAgent: ua,
            })
            break
          }

          case '/sign-up/email': {
            const success = !!sessionUserId && !isErrorShape
            if (!success) break
            if (!shouldEmitAuthEvent('auth.sign_up', sessionIdForDedup ?? email ?? null)) break
            logAuthEvent({
              email: sessionEmail || email,
              userId: sessionUserId,
              action: 'auth.sign_up',
              method: 'email',
              actorIp: ip,
              success: true,
              userAgent: ua,
            })
            break
          }

          // /sign-out is audited from app/api/auth/[...all]/route.ts —
          // session info isn't available here.

          case '/email-otp/send-verification-otp': {
            // Send-OTP success: ack body without error shape.
            const success = !isErrorShape
            if (!success) break
            const otpType = typeof body.type === 'string' ? body.type : undefined
            if (!shouldEmitAuthEvent('auth.otp.send', email ?? null)) break
            logAuthEvent({
              email,
              action: 'auth.otp.send',
              method: otpType ? `otp_${otpType}` : 'otp',
              actorIp: ip,
              success: true,
              userAgent: ua,
              metadata: { otpType },
            })
            break
          }

          case '/sign-in/email-otp':
          case '/email-otp/verify-email': {
            // OTP verify success: newSession populated for sign-in path; ack
            // body for email-verification path. Either way, no error shape.
            const success = !isErrorShape && (!!sessionUserId || returned?.success === true)
            if (path === '/sign-in/email-otp' && success) {
              const keys = await throttleKeys(pool, authSecret, sessionEmail || email, ip)
              if (keys) await recordSuccess(pool, keys)
            }
            if (!success) break
            if (!shouldEmitAuthEvent('auth.otp.verify', sessionIdForDedup ?? email ?? null)) break
            logAuthEvent({
              email: sessionEmail || email,
              userId: sessionUserId,
              action: 'auth.otp.verify',
              method: path === '/email-otp/verify-email' ? 'otp_email-verification' : 'otp_sign-in',
              actorIp: ip,
              success: true,
              userAgent: ua,
            })
            break
          }

          case '/change-password': {
            if (isErrorShape || !oldSession?.user?.id) break
            if (!shouldEmitAuthEvent('auth.password.change', oldSession.session?.id ?? oldSession.user.id)) break
            logAuthEvent({
              email: oldSession.user.email,
              userId: oldSession.user.id,
              action: 'auth.password.change',
              method: 'password',
              actorIp: ip,
              success: true,
              userAgent: ua,
              metadata: { otherSessionsSignedOut: true },
            })
            break
          }

          case '/reset-password':
          case '/email-otp/reset-password': {
            const success = !isErrorShape
            if (!success) break
            if (!shouldEmitAuthEvent('auth.password.reset', email ?? null)) break
            logAuthEvent({
              email,
              action: 'auth.password.reset',
              method: 'email',
              actorIp: ip,
              success: true,
              userAgent: ua,
            })
            break
          }
        }
      } catch (err) {
        // Audit failure must never break the auth flow.
        console.error('[auth.hooks.after] audit log failed:', err)
      }
    }),
  },

  session: {
    modelName: 'auth_sessions',
    fields: {
      userId: 'account_id',
      expiresAt: 'expires_at',
      ipAddress: 'ip_address',
      userAgent: 'user_agent',
      createdAt: 'created_at',
      updatedAt: 'updated_at',
    },
    expiresIn: 60 * 60 * 24,
    updateAge: 60 * 60,
    // Off: every request reads the session row, so an ended or suspended
    // session stops working at once (core 0.7.0).
    cookieCache: {
      enabled: false,
    },
    // The device columns core added to auth_sessions; set only by
    // databaseHooks.session.create.before, never from a request.
    additionalFields: {
      product: { type: 'string', fieldName: 'product', required: false, input: false },
      clientKind: { type: 'string', fieldName: 'client_kind', required: false, input: false },
      signInMethod: { type: 'string', fieldName: 'sign_in_method', required: false, input: false },
      pendingSecondFactor: {
        type: 'boolean', fieldName: 'pending_second_factor', required: false, input: false, defaultValue: false,
      },
      // The second factor that completed the session (core 0.8.0
      // SECOND_FACTOR_METHODS: totp, backup_code); the recovery account's
      // powers need one.
      secondFactor: { type: 'string', fieldName: 'second_factor', required: false, input: false },
      deviceLabel: { type: 'string', fieldName: 'device_label', required: false, input: false },
      location: { type: 'string', fieldName: 'location', required: false, input: false },
    },
  },

  advanced: {
    database: { generateId: () => randomUUID() },
    cookiePrefix: 'better-auth',
    useSecureCookies: process.env.BETTER_AUTH_URL?.startsWith('https') ?? false,
    // The caller's address comes only from the header the auth route sets
    // from the trusted proxy hop, never from the caller's own X-Forwarded-For.
    ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
  },

  // Additional trusted origins (e.g. aliases pointing at the same backend
  // through different DNS names) come from BETTER_AUTH_TRUSTED_ORIGINS as
  // a comma-separated list. Better Auth requires the exact origin a
  // request comes from to be in this list, so a deploy reachable as
  // both X and Y needs both listed.
  // Loopback aliases are expanded and the final list is logged at boot — see
  // lib/trusted-origins.ts for why a bare BETTER_AUTH_URL is a production
  // lockout risk.
  trustedOrigins: buildTrustedOrigins('http://localhost:3000', 'aegis'),
})

/**
 * The server's own session lookup, recovery sessions included: only the
 * recovery routes use it (lib/recovery-guard.ts). Everything else calls
 * auth.api.getSession, which reads a recovery account's session as nobody
 * signed in, so it is refused everywhere but its three powers.
 */
export const getSessionIncludingRecovery = auth.api.getSession
;(auth.api as { getSession: typeof auth.api.getSession }).getSession = withoutRecoverySessions(auth.api.getSession, () => pool)

export type Session = typeof auth.$Infer.Session
export type User = typeof auth.$Infer.Session.user

/** The refusal for a sign-in on this path: it reads like a wrong password or code. */
/**
 * The claims of an ID token received from the provider's token endpoint
 * over TLS (as Better Auth's own Google provider reads them); empty when
 * the token is malformed, which then fails every check.
 */
function idTokenClaims(idToken: string): Record<string, unknown> {
  try {
    const payload = idToken.split('.')[1] ?? ''
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Email-code paths that take the sign-in throttle (requests, checks and the reset itself). */
const OTP_THROTTLED_PATHS = new Set([
  '/email-otp/request-password-reset',
  '/email-otp/reset-password',
  '/email-otp/check-verification-otp',
  '/forget-password/email-otp',
  '/email-otp/send-verification-otp',
])

/**
 * What an emergency account's session may still reach in Better Auth (with
 * the sign-in paths, /sign-in/* and /callback/*): reading the session and
 * signing out, the second-factor step of a sign-in, and Better Auth's own
 * status pages. Everything else is refused for it.
 */
const RECOVERY_SESSION_PATHS = new Set([
  '/get-session',
  '/sign-out',
  '/ok',
  '/error',
  '/sign-up/email',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/two-factor/verify-otp',
  '/email-otp/send-verification-otp',
  '/email-otp/request-password-reset',
  '/forget-password/email-otp',
  '/email-otp/reset-password',
  '/email-otp/check-verification-otp',
])

function tooManyAttempts(wait: number): APIError {
  return new APIError(
    'TOO_MANY_REQUESTS',
    { message: `Too many attempts. Try again in ${wait} seconds.`, code: 'TOO_MANY_ATTEMPTS' },
    { 'Retry-After': String(wait) },
  )
}

/**
 * The second factor this new session was completed with: a code from the
 * authenticator app or a backup code (core SECOND_FACTOR_METHODS). A new
 * session from a password change keeps the one its session used.
 */
function secondFactorFor(path: string | null, ctx: unknown): 'totp' | 'backup_code' | null {
  if (path === '/two-factor/verify-totp') return 'totp'
  if (path === '/two-factor/verify-backup-code') return 'backup_code'
  if (path === '/change-password') {
    const used = (ctx as { context?: { session?: { session?: { secondFactor?: unknown } } } } | null)?.context?.session?.session?.secondFactor
    return used === 'totp' || used === 'backup_code' ? used : null
  }
  return null
}

/**
 * While only the email's count holds sign-in back: whether this password
 * sign-in would go on to a second factor (the password is right and
 * two-factor is on). Devices trusted earlier are forgotten, so the code is
 * asked for. Does the hash work either way.
 */
async function passwordOpensSecondFactor(ctx: unknown, accountId: string, password: string): Promise<boolean> {
  const c = ctx as { context: { password: { hash: (p: string) => Promise<string>; verify: (x: { hash: string; password: string }) => Promise<boolean> } } }
  const r = await pool.query<{ hash: string | null; on: boolean }>(
    `SELECT l.password AS hash, a.two_factor_enabled AS on FROM accounts a
       LEFT JOIN auth_accounts l ON l.account_id = a.id AND l.provider_id = 'credential'
      WHERE a.id = $1`,
    [accountId],
  )
  const row = r.rows[0]
  if (!row?.hash) {
    await c.context.password.hash(password)
    return false
  }
  const right = await c.context.password.verify({ hash: row.hash, password })
  if (!right || !row.on) return false
  await forgetTrustedDevices(accountId)
  return true
}

/** Forget the devices the account chose to trust (the two-factor plugin's records). */
async function forgetTrustedDevices(accountId: string): Promise<void> {
  await pool.query(`DELETE FROM auth_verifications WHERE identifier LIKE 'trust-device-%' AND value = $1`, [accountId])
}

/**
 * A refusal from a database hook. The code makes Better Auth's OAuth callback
 * send it to the error page (/signin) like every other refused Google sign-in.
 */
function linkRefused(): APIError {
  return new APIError('FORBIDDEN', { message: SIGN_IN_REFUSED, code: 'SIGN_IN_REFUSED' })
}

function refusedFor(path: string | null | undefined): APIError {
  if (path === '/sign-in/email') return new APIError('UNAUTHORIZED', { ...PASSWORD_REFUSAL })
  if (path === '/sign-in/email-otp') return new APIError('BAD_REQUEST', { ...EMAIL_CODE_REFUSAL })
  // Coded, so Google's callback sends it to /signin like every other refusal.
  return new APIError('FORBIDDEN', { message: SIGN_IN_REFUSED, code: 'SIGN_IN_REFUSED' })
}

type HookCtx = {
  context: {
    secret: string
    createAuthCookie: (name: string) => { name: string }
    internalAdapter: { findVerificationValue: (id: string) => Promise<{ value: string; expiresAt: Date } | null> }
  }
  getSignedCookie: (name: string, secret: string) => Promise<string | null | false>
}

/**
 * Whether a password sign-in still needs its second factor: two-factor is
 * on and the device is not one the person chose to trust (the two-factor
 * plugin's own trust-device check, read without changing it). Its session is
 * then pending (core: not counted, and really deleted).
 */
async function awaitsSecondFactor(ctx: unknown, accountId: string): Promise<boolean> {
  const r = await pool.query<{ on: boolean }>('SELECT two_factor_enabled AS on FROM accounts WHERE id = $1', [accountId])
  if (r.rows[0]?.on !== true) return false
  try {
    const c = ctx as HookCtx
    const cookie = await c.getSignedCookie(c.context.createAuthCookie('trust_device').name, c.context.secret)
    if (!cookie) return true
    const [token, trustId] = cookie.split('!')
    if (!token || !trustId) return true
    const expected = createHmac('sha256', c.context.secret).update(`${accountId}!${trustId}`).digest('base64url')
    if (expected.length !== token.length || !timingSafeEqual(Buffer.from(expected), Buffer.from(token))) return true
    const v = await c.context.internalAdapter.findVerificationValue(trustId)
    return !(v && v.value === accountId && new Date(v.expiresAt) > new Date())
  } catch {
    return true
  }
}

/** Whether the account with this email has two-factor on (Better Auth's own flag). */
async function hasTwoFactorOn(email: string): Promise<boolean> {
  const r = await pool.query<{ on: boolean }>(
    "SELECT two_factor_enabled AS on FROM accounts WHERE lower(email) = $1 AND status <> 'deleted' LIMIT 1",
    [email],
  )
  return r.rows[0]?.on === true
}

async function hasNoUsers(): Promise<boolean> {
  try {
    const result = await pool.query('SELECT COUNT(*) as count FROM accounts')
    return parseInt(result.rows[0].count, 10) === 0
  } catch {
    // Can't tell — treat as first run so the token is still required.
    return true
  }
}

export async function isRegistrationAllowed(): Promise<boolean> {
  if (process.env.ALLOW_REGISTRATION === 'true') {
    return true
  }
  
  try {
    const result = await pool.query('SELECT COUNT(*) as count FROM accounts')
    const userCount = parseInt(result.rows[0].count, 10)
    return userCount === 0
  } catch {
    // Can't tell: closed. (The first-run claim still needs the setup token,
    // which hasNoUsers() asks for on its own.)
    return false
  }
}

// Allowed email domains for self-service signup AFTER the first-run owner
// claim (unified-auth-bootstrap D3). Sourced from the existing Domains feature:
// domains an admin has marked "Allow self-registration" in
// Settings → Domains (organization_domains.allow_self_registration). No admins
// set ⇒ empty ⇒ signup is invite/admin-only once the first user exists.
// Single-tenant, so no organization_id filter is needed (one org's rows only).
export async function getAllowedSignupDomains(): Promise<string[]> {
  try {
    const result = await pool.query(
      `SELECT lower(domain) AS domain
         FROM organization_domains
        WHERE allow_self_registration = true`
    )
    return result.rows
      .map((r) => (typeof r.domain === 'string' ? r.domain.trim().toLowerCase() : ''))
      .filter(Boolean)
  } catch {
    return []
  }
}

export type SignupState = 'open' | 'closed' | 'domain-gated'

// Live signup posture for the operator tier (unified-auth-bootstrap D4).
// Drives BOTH the server-side gate (hooks.before) and the login page's
// create-account link (via GET /api/v1/auth/signup-status). The gate is the
// enforcement point; the status endpoint is UX only.
//   - open:        first-run (no users yet) or ALLOW_REGISTRATION override
//   - domain-gated: closed to the public, but allowlisted domains may register
//   - closed:      invite-only (admin creates users; they use a set-password link)
export async function getSignupStatus(): Promise<{ state: SignupState; allowedDomains: string[]; googleDomains: string[] }> {
  if (await isRegistrationAllowed()) {
    return { state: 'open', allowedDomains: [], googleDomains: [] }
  }
  const allowedDomains = await getAllowedSignupDomains()
  // Domains whose new accounts sign in with Google (core domain rules): the
  // sign-up page sends those people to Google instead of a password form.
  let googleDomains: string[] = []
  if (googleConfigured()) {
    try {
      const org = await pool.query<{ id: string }>('SELECT id FROM organizations ORDER BY created_at ASC LIMIT 1')
      if (org.rows[0]) googleDomains = await googleSignUpDomains(pool, org.rows[0].id)
    } catch {
      // UX only: without it the page shows the password form, which the
      // server still refuses for a Google domain.
    }
  }
  return { state: allowedDomains.length > 0 ? 'domain-gated' : 'closed', allowedDomains, googleDomains }
}

// Server-side gate: may THIS email self-register right now? Enforcement point
// for unified-auth-bootstrap D2, called from hooks.before on /sign-up/email.
// Invited users never reach /sign-up/email — admin provisions them and they
// set a password via the set-password link — so this only governs self-signup.
export async function isSelfSignupPermitted(email: string): Promise<boolean> {
  const { state, allowedDomains } = await getSignupStatus()
  if (state === 'open') return true
  if (state === 'closed') return false
  const domain = email.split('@')[1]?.trim().toLowerCase()
  return !!domain && allowedDomains.includes(domain)
}
