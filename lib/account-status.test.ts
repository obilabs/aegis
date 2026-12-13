import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isSessionBlocked } from './account-status'

function db(rows: Array<{ status: string }>) {
  return { query: async <T,>() => ({ rows: rows as unknown as T[] }) }
}

describe('isSessionBlocked', () => {
  it('blocks a suspended account (an administrator, or a cascade revoke)', async () => {
    expect(await isSessionBlocked(db([{ status: 'suspended' }]), 'a1')).toBe(true)
  })

  it('blocks invited, locked and deleted accounts', async () => {
    for (const status of ['invited', 'locked', 'deleted']) {
      expect(await isSessionBlocked(db([{ status }]), 'a1'), status).toBe(true)
    }
  })

  it('allows an active account', async () => {
    expect(await isSessionBlocked(db([{ status: 'active' }]), 'a1')).toBe(false)
  })

  it('refuses an account that is not there', async () => {
    expect(await isSessionBlocked(db([]), 'a1')).toBe(true)
  })
})

describe('lib/auth.ts', () => {
  it('checks account status before creating every session', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src).toMatch(/databaseHooks:\s*\{\s*session:\s*\{\s*create:\s*\{\s*before:/)
    expect(src).toContain('isSessionBlocked(pool, session.userId)')
  })
})

describe('lib/auth.ts session hooks', () => {
  it('has one databaseHooks block, so no rule silently replaces another', () => {
    const src = readFileSync(join(__dirname, 'auth.ts'), 'utf8')
    expect(src.match(/databaseHooks:/g)?.length).toBe(1)
    expect(src).toContain('recordSignIn(pool, session')
  })
})
