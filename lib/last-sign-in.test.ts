/**
 * Settings > Users "Last login" is written on every completed sign-in.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RECORD_SIGN_IN_SQL, recordSignIn } from '@/lib/last-sign-in'

describe('recordSignIn', () => {
  it('stamps last_sign_in_at on the signed-in account (the session user is the account)', async () => {
    const query = vi.fn(async () => ({ rowCount: 1 }))
    await recordSignIn({ query }, { userId: 'account-1' })
    expect(query).toHaveBeenCalledWith(RECORD_SIGN_IN_SQL, ['account-1'])
    expect(RECORD_SIGN_IN_SQL).toMatch(/UPDATE accounts SET last_sign_in_at = now\(\) WHERE id::text = \$1/)
  })

  it('never fails the sign-in when the write fails', async () => {
    const query = vi.fn(async () => {
      throw new Error('database unavailable')
    })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(recordSignIn({ query }, { userId: 'account-1' })).resolves.toBeUndefined()
    err.mockRestore()
  })

  it('is called from the Better Auth session-create hook', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src).toMatch(/databaseHooks:\s*\{\s*session:\s*\{\s*create:\s*\{[\s\S]{0,2000}after:[\s\S]{0,200}recordSignIn\(/)
  })
})
