/**
 * Settings > Users "Last login" is written on every completed sign-in.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RECORD_SIGN_IN_SQL, recordSignIn } from '@/lib/last-sign-in'

describe('recordSignIn', () => {
  it('stamps last_login_at on the portal user with the same email as the signed-in account', async () => {
    const query = vi.fn(async () => ({ rowCount: 1 }))
    await recordSignIn({ query }, { userId: 'auth-user-1' })
    expect(query).toHaveBeenCalledWith(RECORD_SIGN_IN_SQL, ['auth-user-1'])
    expect(RECORD_SIGN_IN_SQL).toMatch(/UPDATE users u\s+SET last_login_at = now\(\)/)
    expect(RECORD_SIGN_IN_SQL).toMatch(/lower\(u\.email\) = lower\(au\.email\)/)
  })

  it('skips a session an administrator opened as someone else', async () => {
    const query = vi.fn(async () => ({}))
    await recordSignIn({ query }, { userId: 'auth-user-1', impersonatedBy: 'admin-1' })
    expect(query).not.toHaveBeenCalled()
  })

  it('never fails the sign-in when the write fails', async () => {
    const query = vi.fn(async () => {
      throw new Error('database unavailable')
    })
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(recordSignIn({ query }, { userId: 'auth-user-1' })).resolves.toBeUndefined()
    err.mockRestore()
  })

  it('is called from the Better Auth session-create hook', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src).toMatch(/databaseHooks:\s*\{\s*session:\s*\{\s*create:\s*\{[\s\S]{0,800}after:[\s\S]{0,200}recordSignIn\(/)
  })
})
