import { describe, it, expect } from 'vitest'
import {
  TWO_FACTOR_AUDIT_PATHS,
  changePasswordBody,
  isAuthErrorResult,
  isTwoFactorAuditPath,
  twoFactorAuditEvent,
} from './two-factor-audit'

describe('two-factor and passkey audit rows', () => {
  it('cover every path that changes or uses a second factor', () => {
    expect([...TWO_FACTOR_AUDIT_PATHS].sort()).toEqual(
      [
        '/passkey/delete-passkey',
        '/passkey/verify-authentication',
        '/passkey/verify-registration',
        '/two-factor/disable',
        '/two-factor/enable',
        '/two-factor/verify-backup-code',
        '/two-factor/verify-totp',
      ].sort(),
    )
    expect(isTwoFactorAuditPath('/sign-in/email')).toBe(false)
  })

  it('every path writes a row, success or failure', () => {
    for (const path of TWO_FACTOR_AUDIT_PATHS) {
      for (const failed of [false, true]) {
        for (const signingIn of [false, true]) {
          const e = twoFactorAuditEvent(path, { failed, signingIn })
          expect(e.action).toBeTruthy()
          expect(e.success).toBe(!failed)
        }
      }
    }
  })

  it('turning two-factor on: password step, then the first code', () => {
    expect(twoFactorAuditEvent('/two-factor/enable', { failed: false, signingIn: false }).action).toBe(
      'two_factor_setup_started',
    )
    expect(twoFactorAuditEvent('/two-factor/verify-totp', { failed: false, signingIn: false })).toEqual({
      action: 'two_factor_enabled',
      method: 'totp',
      success: true,
    })
  })

  it('turning it off', () => {
    expect(twoFactorAuditEvent('/two-factor/disable', { failed: false, signingIn: false }).action).toBe(
      'two_factor_disabled',
    )
    expect(twoFactorAuditEvent('/two-factor/disable', { failed: true, signingIn: false }).action).toBe(
      'two_factor_failed',
    )
  })

  it('a code or backup code that completes a sign-in is a login, with its method', () => {
    expect(twoFactorAuditEvent('/two-factor/verify-totp', { failed: false, signingIn: true })).toEqual({
      action: 'login',
      method: 'totp',
      success: true,
    })
    expect(twoFactorAuditEvent('/two-factor/verify-backup-code', { failed: false, signingIn: true })).toEqual({
      action: 'login',
      method: 'backup_code',
      success: true,
    })
  })

  it('a wrong code is a failed two-factor attempt', () => {
    expect(twoFactorAuditEvent('/two-factor/verify-totp', { failed: true, signingIn: true })).toEqual({
      action: 'two_factor_failed',
      method: 'totp',
      success: false,
    })
    expect(twoFactorAuditEvent('/two-factor/verify-backup-code', { failed: true, signingIn: true }).action).toBe(
      'two_factor_failed',
    )
  })

  it('passkeys: added, removed, sign-in and refused sign-in', () => {
    const ok = { failed: false, signingIn: false }
    expect(twoFactorAuditEvent('/passkey/verify-registration', ok).action).toBe('passkey_added')
    expect(twoFactorAuditEvent('/passkey/delete-passkey', ok).action).toBe('passkey_removed')
    expect(twoFactorAuditEvent('/passkey/verify-authentication', ok)).toEqual({
      action: 'login',
      method: 'passkey',
      success: true,
    })
    expect(twoFactorAuditEvent('/passkey/verify-authentication', { failed: true, signingIn: false }).action).toBe(
      'login_failed',
    )
  })
})

describe('isAuthErrorResult', () => {
  it('recognises a thrown APIError (status and body, no top-level code)', () => {
    const err = Object.assign(new Error('Invalid code'), { status: 'UNAUTHORIZED', statusCode: 401, body: { code: 'INVALID_CODE' } })
    expect(isAuthErrorResult(err)).toBe(true)
    expect(isAuthErrorResult({ statusCode: 401, body: {} })).toBe(true)
  })

  it('recognises a { code, message } body', () => {
    expect(isAuthErrorResult({ code: 'INVALID_PASSWORD', message: 'Invalid password' })).toBe(true)
  })

  it('a normal answer is not an error', () => {
    expect(isAuthErrorResult({ status: true })).toBe(false)
    expect(isAuthErrorResult({ token: 'x', user: {} })).toBe(false)
    expect(isAuthErrorResult(undefined)).toBe(false)
  })
})

describe('changing your password', () => {
  it('always signs out your other sessions', () => {
    expect(changePasswordBody({ currentPassword: 'a', newPassword: 'b' }).revokeOtherSessions).toBe(true)
    expect(changePasswordBody({ currentPassword: 'a', newPassword: 'b', revokeOtherSessions: false }).revokeOtherSessions).toBe(true)
    expect(changePasswordBody(undefined)).toEqual({ revokeOtherSessions: true })
  })
})
