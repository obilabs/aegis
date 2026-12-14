/**
 * Two-factor sign-in and passkeys: the wiring no unit test of a function
 * reaches.
 *
 * 1. Whether a person has two-factor on is the auth library's own
 *    user.twoFactorEnabled. My Account reads that, not a column of ours.
 * 2. Turning two-factor on and off sends the current password.
 * 3. Turning two-factor on, and signing in with a code, answer with several
 *    cookies at once; the bundled nginx must pass that answer through.
 * 4. Passkeys are bound to a configured address, never a host written in code.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'

const ROOT = join(__dirname, '..')
const read = (...p: string[]) => readFileSync(join(ROOT, ...p), 'utf8')

describe('My Account two-factor settings', () => {
  const ui = read('components', 'account', 'TwoFactorSettings.tsx')

  it('reads the status the auth library sets', () => {
    expect(ui).toMatch(/twoFactorEnabled/)
    expect(ui).not.toMatch(/two_factor_enabled/)
  })

  it('sends the current password to turn two-factor on and off', () => {
    expect(ui).toMatch(/twoFactor\.enable\(\{\s*password\s*\}\)/)
    expect(ui).toMatch(/twoFactor\.disable\(\{\s*password\s*\}\)/)
  })
})

describe('the bundled nginx passes sign-in answers with several cookies', () => {
  it.each([['nginx.conf'], ['nginx.prod.conf']])('%s sets a header buffer of at least 16k', (file) => {
    const conf = read('nginx', file)
    const m = conf.match(/proxy_buffer_size\s+(\d+)k;/)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBeGreaterThanOrEqual(16)
  })
})

describe('lib/auth.ts', () => {
  const auth = read('lib', 'auth.ts')

  it('audits two-factor and passkey requests from Better Auth hooks.after', () => {
    expect(auth).toMatch(/isTwoFactorAuditPath\(path\)/)
    expect(auth).toMatch(/twoFactorAuditEvent\(path,/)
  })

  it('signs out other sessions on a password change, whatever the request asks', () => {
    expect(auth).toMatch(/ctx\.path === '\/change-password'[\s\S]{0,200}changePasswordBody\(ctx\.body\)/)
  })

  it('refuses a sign-in code by email for an account with two-factor on', () => {
    expect(auth).toMatch(/ctx\.path === '\/sign-in\/email-otp'[\s\S]{0,2000}hasTwoFactorOn\(/)
    expect(auth).toMatch(/SELECT two_factor_enabled AS on FROM accounts/)
  })

  it('has no sign-in route of its own that checks a password', () => {
    // Every password sign-in goes through Better Auth's /sign-in/email, where
    // the two-factor plugin asks for the code. app/api/auth holds only the
    // catch-all handler; app/api/v1/auth only the set-password link and signup status.
    expect(readdirSync(join(ROOT, 'app', 'api', 'auth')).sort()).toEqual(['[...all]'])
    expect(readdirSync(join(ROOT, 'app', 'api', 'v1', 'auth')).sort()).toEqual(['set-password', 'signup-status'])
  })
})

describe('passkeys', () => {
  it('take their site name and origin from lib/passkey-config.ts', () => {
    const auth = read('lib', 'auth.ts')
    expect(auth).toMatch(/rpID:\s*passkeyRpId\(\)/)
    expect(auth).toMatch(/origin:\s*passkeyOrigin\(\)/)
  })
})
