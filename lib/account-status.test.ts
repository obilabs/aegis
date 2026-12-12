import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isSessionBlocked } from './account-status'

function db(rows: Array<{ status: string | null; disabled_at: Date | null }>) {
  return { query: async <T,>() => ({ rows: rows as unknown as T[] }) }
}

describe('isSessionBlocked', () => {
  it('blocks a cascade-disabled MSP account', async () => {
    expect(await isSessionBlocked(db([{ status: 'disabled', disabled_at: new Date() }]), 'u1')).toBe(true)
  })

  it('blocks inactive and suspended accounts', async () => {
    expect(await isSessionBlocked(db([{ status: 'inactive', disabled_at: null }]), 'u1')).toBe(true)
    expect(await isSessionBlocked(db([{ status: 'suspended', disabled_at: null }]), 'u1')).toBe(true)
  })

  it('allows an active account', async () => {
    expect(await isSessionBlocked(db([{ status: 'active', disabled_at: null }]), 'u1')).toBe(false)
  })

  it('allows when no app account exists yet (first run)', async () => {
    expect(await isSessionBlocked(db([]), 'u1')).toBe(false)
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
