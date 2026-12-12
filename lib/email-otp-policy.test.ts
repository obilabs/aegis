/**
 * Sign-in by email code and password reset say at once when email is not set
 * up, instead of showing "Code sent" for a code that never arrives.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { emailOtpUnavailableMessage } from '@/lib/email-otp-policy'

describe('emailOtpUnavailableMessage', () => {
  it('blocks sign-in by code and password reset without email', () => {
    expect(emailOtpUnavailableMessage('sign-in', false)).toMatch(/email is not set up/)
    expect(emailOtpUnavailableMessage('forget-password', false)).toMatch(/Password reset is currently unavailable/)
  })

  it('lets email verification queue without email, and everything through with email', () => {
    expect(emailOtpUnavailableMessage('email-verification', false)).toBeNull()
    expect(emailOtpUnavailableMessage('sign-in', true)).toBeNull()
    expect(emailOtpUnavailableMessage('forget-password', true)).toBeNull()
  })

  it('is checked for sign-in codes in the Better Auth sender', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src).toMatch(/if \(type === 'forget-password' \|\| type === 'sign-in'\)[\s\S]{0,200}emailOtpUnavailableMessage\(type/)
  })
})
