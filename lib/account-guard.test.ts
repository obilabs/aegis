/**
 * Who may take access away from an owner or administrator
 * (lib/account-guard.ts). Fails if an admin may change or remove an owner, a
 * non-administrator may change or remove an administrator, or the last
 * active owner may lose access.
 */
import { describe, expect, it } from 'vitest'
import { decideAccountChange, type AccountGuardFacts } from './account-guard'

const base: AccountGuardFacts = {
  actorIsOwner: false,
  actorIsAdmin: false,
  targetHoldsOwner: false,
  targetIsAdmin: false,
  targetIsLastActiveOwner: false,
  targetHoldsRecovery: false,
}

describe('decideAccountChange', () => {
  it('only an owner changes or removes an owner', () => {
    const owner = { ...base, targetHoldsOwner: true, targetIsAdmin: true }
    expect(decideAccountChange({ ...owner, actorIsAdmin: true }, { removesAccess: true })).toMatchObject({ ok: false, status: 403 })
    expect(decideAccountChange({ ...owner, actorIsAdmin: true }, { removesAccess: false })).toMatchObject({ ok: false, status: 403 })
    expect(decideAccountChange({ ...owner, actorIsAdmin: true, actorIsOwner: true }, { removesAccess: true })).toEqual({ ok: true })
  })

  it('only an owner or admin changes or removes an administrator', () => {
    const admin = { ...base, targetIsAdmin: true }
    expect(decideAccountChange(admin, { removesAccess: true })).toMatchObject({ ok: false, status: 403 })
    expect(decideAccountChange({ ...admin, actorIsAdmin: true }, { removesAccess: true })).toEqual({ ok: true })
  })

  it('never removes the last active owner', () => {
    const last = { ...base, targetHoldsOwner: true, targetIsAdmin: true, targetIsLastActiveOwner: true, actorIsOwner: true, actorIsAdmin: true }
    expect(decideAccountChange(last, { removesAccess: true })).toMatchObject({ ok: false, status: 409 })
    expect(decideAccountChange(last, { removesAccess: false })).toEqual({ ok: true })
  })

  it('only an owner changes the emergency account', () => {
    const glass = { ...base, targetHoldsRecovery: true }
    expect(decideAccountChange({ ...glass, actorIsAdmin: true }, { removesAccess: true })).toMatchObject({ ok: false, status: 403 })
    expect(decideAccountChange({ ...glass, actorIsAdmin: true }, { removesAccess: false })).toMatchObject({ ok: false, status: 403 })
    expect(decideAccountChange({ ...glass, actorIsAdmin: true, actorIsOwner: true }, { removesAccess: true })).toEqual({ ok: true })
  })

  it('lets anyone allowed to manage accounts change an ordinary account', () => {
    expect(decideAccountChange(base, { removesAccess: true })).toEqual({ ok: true })
  })
})
