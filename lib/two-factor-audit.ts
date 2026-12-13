/**
 * Which audit row a two-factor or passkey request writes. Pure, so it can be
 * tested without Better Auth; lib/auth.ts calls it from hooks.after, because
 * Better Auth's handler answers these paths before any route of ours runs.
 */

export const TWO_FACTOR_AUDIT_PATHS = [
  '/two-factor/enable',
  '/two-factor/disable',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/passkey/verify-registration',
  '/passkey/delete-passkey',
  '/passkey/verify-authentication',
] as const

export type TwoFactorAuditPath = (typeof TWO_FACTOR_AUDIT_PATHS)[number]

export type TwoFactorAuditAction =
  | 'auth.sign_in'
  | 'auth.sign_in.failure'
  | 'auth.two_factor.setup'
  | 'auth.two_factor.enable'
  | 'auth.two_factor.disable'
  | 'auth.two_factor.failure'
  | 'auth.passkey.add'
  | 'auth.passkey.remove'
  | 'auth.passkey.failure'

export interface TwoFactorAuditEvent {
  action: TwoFactorAuditAction
  method: 'password' | 'totp' | 'backup_code' | 'passkey'
  success: boolean
}

export function isTwoFactorAuditPath(path: string): path is TwoFactorAuditPath {
  return (TWO_FACTOR_AUDIT_PATHS as readonly string[]).includes(path)
}

/**
 * True when Better Auth's `returned` is a refusal: an APIError (status and
 * body, no top-level code) or a plain `{ code, message }` body.
 */
export function isAuthErrorResult(returned: unknown): boolean {
  if (!returned || typeof returned !== 'object') return false
  if (returned instanceof Error) return true
  const r = returned as Record<string, unknown>
  if (typeof r.code === 'string') return true
  if (typeof r.statusCode === 'number' && r.statusCode >= 400) return true
  return false
}

/**
 * @param failed     the request was refused
 * @param signingIn  the request carried the two-factor cookie of a sign-in in
 *                   progress (so a code completes a sign-in rather than
 *                   confirming two-factor while turning it on)
 */
export function twoFactorAuditEvent(
  path: TwoFactorAuditPath,
  { failed, signingIn }: { failed: boolean; signingIn: boolean },
): TwoFactorAuditEvent {
  switch (path) {
    case '/two-factor/enable':
      return failed
        ? { action: 'auth.two_factor.failure', method: 'password', success: false }
        : { action: 'auth.two_factor.setup', method: 'password', success: true }
    case '/two-factor/disable':
      return failed
        ? { action: 'auth.two_factor.failure', method: 'password', success: false }
        : { action: 'auth.two_factor.disable', method: 'password', success: true }
    case '/two-factor/verify-totp':
    case '/two-factor/verify-backup-code': {
      const method = path === '/two-factor/verify-totp' ? 'totp' : 'backup_code'
      if (failed) return { action: 'auth.two_factor.failure', method, success: false }
      return { action: signingIn ? 'auth.sign_in' : 'auth.two_factor.enable', method, success: true }
    }
    case '/passkey/verify-registration':
      return failed
        ? { action: 'auth.passkey.failure', method: 'passkey', success: false }
        : { action: 'auth.passkey.add', method: 'passkey', success: true }
    case '/passkey/delete-passkey':
      return failed
        ? { action: 'auth.passkey.failure', method: 'passkey', success: false }
        : { action: 'auth.passkey.remove', method: 'passkey', success: true }
    case '/passkey/verify-authentication':
      return failed
        ? { action: 'auth.sign_in.failure', method: 'passkey', success: false }
        : { action: 'auth.sign_in', method: 'passkey', success: true }
  }
}

/**
 * Changing your own password always signs out your other sessions (the
 * current one is kept), whatever the request asked for. Returns the body to
 * use for /change-password.
 */
export function changePasswordBody(body: unknown): Record<string, unknown> {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  return { ...b, revokeOtherSessions: true }
}
