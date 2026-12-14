/**
 * lib/sign-in.ts (no database) and the Better Auth settings core 0.7.0 asks
 * every product for (core README, section 6), read from lib/auth.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { clientAddress, deviceLabel, googleConfigured, googleProfileRefused, roughLocation, signInMethodFor } from './sign-in'
import { googleDomainFor } from './sign-up-domains'

describe('signInMethodFor', () => {
  it('names the method of each path that signs someone in', () => {
    expect(signInMethodFor('/sign-in/email')).toBe('credential')
    expect(signInMethodFor('/sign-up/email')).toBe('credential')
    expect(signInMethodFor('/change-password')).toBe('credential')
    expect(signInMethodFor('/two-factor/verify-totp')).toBe('credential')
    expect(signInMethodFor('/sign-in/email-otp')).toBe('email-code')
    expect(signInMethodFor('/passkey/verify-authentication')).toBe('passkey')
    expect(signInMethodFor('/callback/:id', { id: 'google' })).toBe('google')
    expect(signInMethodFor('/sign-in/social', null, { provider: 'google' })).toBe('google')
  })

  it('names nothing for any other path, so the session is refused', () => {
    expect(signInMethodFor('/update-user')).toBeNull()
    expect(signInMethodFor('/callback/:id')).toBeNull()
    expect(signInMethodFor(null)).toBeNull()
  })
})

describe('deviceLabel and roughLocation', () => {
  it('reads a browser and a system from the user agent', () => {
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:130.0) Gecko/20100101 Firefox/130.0')).toBe('Firefox on Windows')
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1')).toBe('Safari on iPhone')
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36 Edg/130.0')).toBe('Edge on Mac')
    expect(deviceLabel('')).toBeNull()
  })

  it('takes a country only from a proxy header, never a guess', () => {
    expect(roughLocation(new Headers({ 'cf-ipcountry': 'ca' }))).toBe('CA')
    expect(roughLocation(new Headers({ 'cf-ipcountry': 'XX' }))).toBeNull()
    expect(roughLocation(new Headers())).toBeNull()
  })
})

describe('googleConfigured', () => {
  it('needs both the client id and the secret', () => {
    expect(googleConfigured({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's' } as unknown as NodeJS.ProcessEnv)).toBe(true)
    expect(googleConfigured({ GOOGLE_CLIENT_ID: 'id' } as unknown as NodeJS.ProcessEnv)).toBe(false)
  })
})

describe('lib/auth.ts on core 0.7.0', () => {
  const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')

  it('turns the session cookie cache off, so an ended session stops at once', () => {
    expect(src).toMatch(/cookieCache:\s*\{\s*enabled:\s*false/)
    expect(src).not.toMatch(/cookieCache:\s*\{\s*enabled:\s*true/)
  })

  it('accepts signed bearer tokens only', () => {
    expect(src).toMatch(/bearer\(\{\s*requireSignature:\s*true\s*\}\)/)
    expect(src).not.toMatch(/bearer\(\)/)
  })

  it('declares the session device fields, set by the server only', () => {
    for (const f of ['product', 'clientKind', 'signInMethod', 'pendingSecondFactor', 'deviceLabel', 'location']) {
      expect(src).toMatch(new RegExp(`${f}:\\s*\\{[^}]*input:\\s*false`))
    }
    expect(src).toMatch(/product:\s*PRODUCT/)
  })

  it('forces revoking other sessions on a password change', () => {
    expect(src).toMatch(/ctx\.path === '\/change-password'[\s\S]{0,200}changePasswordBody\(ctx\.body\)/)
  })
})

describe('Google accounts', () => {
  const noDb = { query: async () => { throw new Error('not called') } } as never

  it('takes Google Workspace accounts only: no hosted domain or a Gmail address is refused', async () => {
    expect(await googleProfileRefused(noDb, null, { email: 'a@corp.test', email_verified: true })).toBe(true)
    expect(await googleProfileRefused(noDb, null, { email: 'a@gmail.com', email_verified: true, hd: 'gmail.com' })).toBe(true)
    expect(await googleProfileRefused(noDb, null, { email: 'a@corp.test', email_verified: true, hd: 'corp.test' })).toBe(false)
    // Every Google sign-in: the hosted domain is the email's, and the email is verified.
    expect(await googleProfileRefused(noDb, null, { email: 'x@norule.test', email_verified: true, hd: 'evil.test' })).toBe(true)
    expect(await googleProfileRefused(noDb, null, { email: 'a@corp.test', email_verified: false, hd: 'corp.test' })).toBe(true)
  })

  it('the sign-up page finds the Google domain of an email, that exact domain only', () => {
    expect(googleDomainFor('Gwen@Corp.test', ['corp.test'])).toBe('corp.test')
    expect(googleDomainFor('a@eu.corp.test', ['corp.test'])).toBeNull()
    expect(googleDomainFor('a@notcorp.test', ['corp.test'])).toBeNull()
    expect(googleDomainFor('a@corp.test', undefined)).toBeNull()
  })

  it('lib/auth.ts reads the ID token through the hosted-domain check', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src).toMatch(/getUserInfo: async[\s\S]{0,400}googleProfileRefused\(/)
    expect(src).not.toMatch(/mapProfileToUser/)
  })

  it('registers Google only when configured, redirect sign-in only', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src).toMatch(/socialProviders: !googleConfigured\(\) \? \{\} :/)
    expect(src).toMatch(/disableIdTokenSignIn: true/)
  })
})

describe('clientAddress', () => {
  const h = (xff: string) => new Headers({ 'x-forwarded-for': xff })
  it('reads the entry the trusted proxy wrote, never what the caller sent before it', () => {
    expect(clientAddress(h('6.6.6.6, 203.0.113.9'), {} as never)).toBe('203.0.113.9')
    expect(clientAddress(h('6.6.6.6, 198.51.100.1, 10.0.0.2'), { AEGIS_TRUSTED_PROXY_HOPS: '2' } as never)).toBe('198.51.100.1')
    expect(clientAddress(h('203.0.113.9'), { AEGIS_TRUSTED_PROXY_HOPS: '2' } as never)).toBeNull()
    expect(clientAddress(new Headers(), {} as never)).toBeNull()
  })
})
