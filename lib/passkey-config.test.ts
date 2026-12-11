import { describe, it, expect } from 'vitest'
import { passkeyRpId, passkeyOrigin } from './passkey-config'

describe('passkey site name and origin', () => {
  it('come from BETTER_AUTH_URL', () => {
    const env = { BETTER_AUTH_URL: 'https://help.example.org/' }
    expect(passkeyRpId(env)).toBe('help.example.org')
    expect(passkeyOrigin(env)).toBe('https://help.example.org')
  })

  it('keep the port in the origin but not in the site name', () => {
    const env = { BETTER_AUTH_URL: 'http://localhost:18480' }
    expect(passkeyRpId(env)).toBe('localhost')
    expect(passkeyOrigin(env)).toBe('http://localhost:18480')
  })

  it('can be set explicitly', () => {
    const env = {
      BETTER_AUTH_URL: 'http://aegis:3000',
      PASSKEY_RP_ID: 'example.org',
      PASSKEY_ORIGIN: 'https://help.example.org/',
    }
    expect(passkeyRpId(env)).toBe('example.org')
    expect(passkeyOrigin(env)).toBe('https://help.example.org')
  })

  it('fall back to localhost when nothing is set or the address is unreadable', () => {
    expect(passkeyRpId({})).toBe('localhost')
    expect(passkeyOrigin({})).toBe('http://localhost:3000')
    expect(passkeyRpId({ BETTER_AUTH_URL: 'not a url' })).toBe('localhost')
  })
})
