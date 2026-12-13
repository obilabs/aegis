import { betterAuth } from 'better-auth'
import { buildTrustedOrigins } from '@/lib/trusted-origins'
import { twoFactor, bearer, emailOTP } from 'better-auth/plugins'
import { passkey } from '@better-auth/passkey'
import { passkeyRpId, passkeyOrigin } from '@/lib/passkey-config'
import { createAuthMiddleware, APIError } from 'better-auth/api'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { logAuthEvent } from '@/lib/audit'
import { isSessionBlocked } from '@/lib/account-status'
import { recordSignIn } from '@/lib/last-sign-in'
import { prepareNewAccount } from '@/lib/new-account'
import { grantSignupMember } from '@/lib/role-store'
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

// Personal Gmail domains that should be blocked
const BLOCKED_DOMAINS = ['gmail.com', 'googlemail.com']

// Helper to check if an email is from a personal Gmail account
function isPersonalGmail(email: string): boolean {
  const domain = email.split('@')[1]?.toLowerCase()
  return BLOCKED_DOMAINS.includes(domain)
}

export const auth = betterAuth({
  appName: 'Aegis',
  database: pool,

  // Env wins; otherwise a persisted/auto-generated secret so sessions survive
  // restarts on a minimal .env. Better Auth would otherwise mint a NEW secret
  // every boot when BETTER_AUTH_SECRET is unset, invalidating all sessions
  // (spec: zero-config-secret-bootstrap).
  secret: resolveSecret('BETTER_AUTH_SECRET'),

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
  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          if (await isSessionBlocked(pool, session.userId)) {
            throw new APIError('FORBIDDEN', {
              message: 'This account is disabled. Ask an administrator to restore it.',
            })
          }
        },
        after: async (session) => {
          await recordSignIn(pool, session as { userId?: string })
        },
      },
    },
    user: {
      create: {
        before: async (user, ctx) => {
          const prepared = await prepareNewAccount(pool, user, ctx?.path ?? null, isSelfSignupPermitted)
          if (!prepared.ok) {
            throw new APIError('FORBIDDEN', { message: prepared.message })
          }
          return { data: { ...user, ...prepared.fields } }
        },
        // The account now exists: a self-signup gets the member role, and
        // nothing more (lib/role-store.ts grantSignupMember).
        after: async (user) => {
          await grantSignupMember(pool, (user as { id: string }).id)
        },
      },
    },
  },

  emailAndPassword: {
    enabled: true,
    requireEmailVerification: false,
  },

  socialProviders: {
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
      scope: ['openid', 'email', 'profile'],
      mapProfileToUser: (profile) => {
        const hostedDomain = profile.hd
        const email = profile.email as string

        if (!hostedDomain || isPersonalGmail(email)) {
          throw new Error('PERSONAL_GMAIL_NOT_ALLOWED')
        }

        return {
          email: email,
          name: profile.name as string,
          image: profile.picture as string,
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

  onAPIError: {
    onError: (error) => {
      if (error instanceof Error && error.message?.includes('PERSONAL_GMAIL_NOT_ALLOWED')) {
        console.error('Personal Gmail login blocked:', error.message)
      }
    },
  },

  plugins: [
    twoFactor({
      issuer: 'Aegis Portal',
      totpOptions: {
        period: 30,
        digits: 6,
      },
      schema: {
        twoFactor: {
          modelName: 'two_factor',
          fields: {
            userId: 'account_id',
            backupCodes: 'backup_codes',
          },
        },
        user: {
          fields: { twoFactorEnabled: 'two_factor_enabled' },
        },
      },
    }),
    // Passkeys (fingerprint, face, device PIN or security key), in the core
    // `passkeys` table; the site name and origin from lib/passkey-config.ts.
    passkey({
      rpName: 'Aegis',
      rpID: passkeyRpId(),
      origin: passkeyOrigin(),
      schema: {
        passkey: {
          modelName: 'passkeys',
          fields: {
            userId: 'account_id',
            publicKey: 'public_key',
            credentialID: 'credential_id',
            deviceType: 'device_type',
            backedUp: 'backed_up',
            createdAt: 'created_at',
          },
        },
      },
    }),
    bearer(),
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
      // Changing your own password signs out your other sessions; the
      // current one is kept. Not left to the request to ask for.
      if (ctx.path === '/change-password') {
        return { context: { body: changePasswordBody(ctx.body) } }
      }
      // A sign-in code by email is a single factor. With two-factor on, the
      // account signs in with password and code, or with a passkey.
      if (ctx.path === '/sign-in/email-otp') {
        const body = (ctx.body || {}) as Record<string, unknown>
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
        if (email && (await hasTwoFactorOn(email))) {
          throw new APIError('FORBIDDEN', {
            message:
              'Two-factor authentication is on for this account. Sign in with your password and a code, or with a passkey.',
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
    }),
    after: createAuthMiddleware(async (ctx) => {
      try {
        const path = ctx.path
        // (Removed dev debug log line that printed `returned` payloads.)
        const ip = ctx.request?.headers?.get('x-forwarded-for')?.split(',')[0]?.trim() ||
          ctx.request?.headers?.get('x-real-ip') || null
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
    cookieCache: {
      enabled: true,
      maxAge: 60 * 5,
    },
  },

  advanced: {
    database: { generateId: () => randomUUID() },
    cookiePrefix: 'better-auth',
    useSecureCookies: process.env.BETTER_AUTH_URL?.startsWith('https') ?? false,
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

export type Session = typeof auth.$Infer.Session
export type User = typeof auth.$Infer.Session.user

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
    return true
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
// create-account link (via GET /api/auth/signup-status). The gate is the
// enforcement point; the status endpoint is UX only.
//   - open:        first-run (no users yet) or ALLOW_REGISTRATION override
//   - domain-gated: closed to the public, but allowlisted domains may register
//   - closed:      invite-only (admin creates users; they use a set-password link)
export async function getSignupStatus(): Promise<{ state: SignupState; allowedDomains: string[] }> {
  if (await isRegistrationAllowed()) {
    return { state: 'open', allowedDomains: [] }
  }
  const allowedDomains = await getAllowedSignupDomains()
  return { state: allowedDomains.length > 0 ? 'domain-gated' : 'closed', allowedDomains }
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
