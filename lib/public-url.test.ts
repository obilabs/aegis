/**
 * Emailed and shown set-password links use only the configured public
 * address (BETTER_AUTH_URL), never a request header; a production install
 * on a local address sends none until it is set (lib/setup-tokens.ts).
 */
import { describe, expect, it } from 'vitest'
import { configuredPublicUrl } from './setup-tokens'

describe('configuredPublicUrl', () => {
  it('is the configured address, without a trailing slash', () => {
    expect(configuredPublicUrl({ BETTER_AUTH_URL: 'https://help.example.com/', NODE_ENV: 'production' })).toEqual({ url: 'https://help.example.com' })
  })

  it('refuses when nothing is configured', () => {
    expect(configuredPublicUrl({ NODE_ENV: 'production' })).toMatchObject({ error: expect.stringMatching(/BETTER_AUTH_URL/) })
  })

  it('refuses a local address in production', () => {
    for (const u of ['http://localhost:8080', 'http://127.0.0.1:3000', 'http://0.0.0.0:3000', 'http://[::1]:3000']) {
      expect(configuredPublicUrl({ BETTER_AUTH_URL: u, NODE_ENV: 'production' })).toMatchObject({ error: expect.stringMatching(/BETTER_AUTH_URL/) })
    }
  })

  it('takes a local address outside production, or with AEGIS_ALLOW_LOCAL_URL=true for a test install', () => {
    expect(configuredPublicUrl({ BETTER_AUTH_URL: 'http://localhost:8080', NODE_ENV: 'development' })).toEqual({ url: 'http://localhost:8080' })
    expect(configuredPublicUrl({ BETTER_AUTH_URL: 'http://localhost:8080', NODE_ENV: 'production', AEGIS_ALLOW_LOCAL_URL: 'true' })).toEqual({ url: 'http://localhost:8080' })
  })

  it('never reads a request header', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync(new URL('./setup-tokens.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/x-forwarded-host/i)
  })
})
