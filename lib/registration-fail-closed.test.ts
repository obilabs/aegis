/**
 * isRegistrationAllowed (lib/auth.ts) answers "closed" when it cannot read the
 * database. Fails if a database error opens self-registration.
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/db', () => ({
  pool: { query: vi.fn(async () => { throw new Error('connection refused') }) },
  query: vi.fn(),
  queryOne: vi.fn(),
}))

describe('isRegistrationAllowed', () => {
  it('is false when the account count cannot be read', async () => {
    delete process.env.ALLOW_REGISTRATION
    const { isRegistrationAllowed, getSignupStatus } = await import('./auth')
    expect(await isRegistrationAllowed()).toBe(false)
    expect((await getSignupStatus()).state).toBe('closed')
  }, 30_000) // importing lib/auth loads Better Auth
})
