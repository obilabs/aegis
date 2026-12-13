/**
 * The role-grant policy itself (lib/role-grants.ts). The route-level test in
 * app/api/portal/users/role-grants.test.ts drives the handlers against a fake
 * database; these pin the pure decisions directly, so a refactor of either side
 * cannot quietly change what the policy allows.
 */
import { describe, expect, it, vi } from 'vitest'
import { accountWriteRefusal, decideLastAdmin, decidePrivilegedUpdate, decideRoleOnCreate } from './role-grants'

const ADMIN = 'actor-admin'
const MANAGER = 'actor-manager' // accounts:write permission, not an administrator
const TARGET = 'target-user'

/** A legitimate grant: an admin gives a non-admin role to someone else. */
const base = {
  actorUserId: ADMIN,
  actorIsAdmin: true,
  actorCanGrant: true,
  targetUserId: TARGET,
  changesRole: true,
  newRoleIsAdmin: false,
  targetIsAdmin: false,
  touchesPrivileged: true,
}

const refused = (d: ReturnType<typeof decidePrivilegedUpdate>) => {
  expect(d.ok).toBe(false)
  if (d.ok) throw new Error('unreachable')
  expect(d.status).toBe(403)
  return d.error
}

describe('decideRoleOnCreate', () => {
  it('refuses an admin role at account creation, admin or not', () => {
    const d = decideRoleOnCreate({ roleIsAdmin: true, actorCanGrant: true })
    expect(d.ok).toBe(false)
    if (!d.ok) expect(d.status).toBe(403)
  })

  it('allows a non-admin role from an owner or admin', () => {
    expect(decideRoleOnCreate({ roleIsAdmin: false, actorCanGrant: true })).toEqual({ ok: true })
  })

  it('refuses any role at creation from someone who is not an owner or admin', () => {
    const d = decideRoleOnCreate({ roleIsAdmin: false, actorCanGrant: false })
    expect(d.ok).toBe(false)
    if (!d.ok) expect(d.status).toBe(403)
  })
})

describe('decidePrivilegedUpdate', () => {
  it('refuses a self role change — even by an admin', () => {
    expect(
      refused(decidePrivilegedUpdate({ ...base, targetUserId: ADMIN, newRoleIsAdmin: false })),
    ).toMatch(/your own role/i)
    // And the self-grant of an admin role is the same refusal.
    refused(
      decidePrivilegedUpdate({
        ...base,
        actorUserId: MANAGER,
        actorIsAdmin: false,
        actorCanGrant: false,
        targetUserId: MANAGER,
        newRoleIsAdmin: true,
      }),
    )
  })

  it('refuses a non-admin holding user_management granting an admin role', () => {
    expect(
      refused(
        decidePrivilegedUpdate({
          ...base,
          actorUserId: MANAGER,
          actorIsAdmin: false,
          actorCanGrant: false,
          newRoleIsAdmin: true,
        }),
      ),
    ).toMatch(/only an administrator can grant an administrator role/i)
  })

  it('refuses a non-admin modifying an admin target, by role or by status', () => {
    // role change on an admin
    expect(
      refused(
        decidePrivilegedUpdate({
          ...base,
          actorUserId: MANAGER,
          actorIsAdmin: false,
          actorCanGrant: false,
          targetIsAdmin: true,
        }),
      ),
    ).toMatch(/administrator's role or status/i)
    // status-only change on an admin (changesRole false, still privileged)
    refused(
      decidePrivilegedUpdate({
        ...base,
        actorUserId: MANAGER,
        actorIsAdmin: false,
        actorCanGrant: false,
        changesRole: false,
        targetIsAdmin: true,
      }),
    )
  })

  it('allows the legitimate paths', () => {
    // an admin grants an admin role to someone else
    expect(decidePrivilegedUpdate({ ...base, newRoleIsAdmin: true })).toEqual({ ok: true })
    // an admin changes another admin's status
    expect(
      decidePrivilegedUpdate({ ...base, changesRole: false, targetIsAdmin: true }),
    ).toEqual({ ok: true })
    // accounts:write suspends a non-admin (no role change)
    expect(
      decidePrivilegedUpdate({ ...base, actorUserId: MANAGER, actorIsAdmin: false, actorCanGrant: false, changesRole: false }),
    ).toEqual({ ok: true })
    // nothing privileged in the update at all
    expect(
      decidePrivilegedUpdate({
        ...base,
        actorUserId: MANAGER,
        actorIsAdmin: false,
        actorCanGrant: false,
        changesRole: false,
        touchesPrivileged: false,
        targetIsAdmin: true,
      }),
    ).toEqual({ ok: true })
  })
})

describe('only an owner or admin gives roles', () => {
  it('refuses accounts:write giving even a non-admin role', () => {
    expect(
      refused(decidePrivilegedUpdate({ ...base, actorUserId: MANAGER, actorIsAdmin: false, actorCanGrant: false })),
    ).toMatch(/only an owner or admin gives roles/i)
  })

  it('refuses a custom admin:full role that is not owner or admin', () => {
    expect(
      refused(decidePrivilegedUpdate({ ...base, actorIsAdmin: true, actorCanGrant: false })),
    ).toMatch(/only an owner or admin gives roles/i)
  })
})

describe('decideLastAdmin', () => {
  const activeAdmin = {
    targetIsActiveAdmin: true,
    willDeactivate: false,
    willChangeRole: false,
    newRoleIsAdmin: false,
  }
  const count = (n: number) => vi.fn(async () => n)

  it('refuses deactivating the final active admin', async () => {
    const d = await decideLastAdmin({ ...activeAdmin, willDeactivate: true }, count(1))
    expect(d.ok).toBe(false)
    if (!d.ok) {
      expect(d.status).toBe(409)
      expect(d.error).toMatch(/last administrator/i)
    }
  })

  it('refuses moving the final active admin to a non-admin role', async () => {
    const d = await decideLastAdmin({ ...activeAdmin, willChangeRole: true }, count(1))
    expect(d.ok).toBe(false)
  })

  it('refuses when there are no active admins left to count', async () => {
    expect((await decideLastAdmin({ ...activeAdmin, willDeactivate: true }, count(0))).ok).toBe(false)
  })

  it('allows the same change when another active admin remains', async () => {
    expect(await decideLastAdmin({ ...activeAdmin, willDeactivate: true }, count(2))).toEqual({
      ok: true,
    })
    expect(await decideLastAdmin({ ...activeAdmin, willChangeRole: true }, count(2))).toEqual({
      ok: true,
    })
  })

  it('allows moving the final admin to another admin role', async () => {
    const counter = count(1)
    expect(
      await decideLastAdmin(
        { ...activeAdmin, willChangeRole: true, newRoleIsAdmin: true },
        counter,
      ),
    ).toEqual({ ok: true })
    expect(counter, 'no admin access is lost, so no count is needed').not.toHaveBeenCalled()
  })

  it('does not count admins when the target is not an active admin', async () => {
    const counter = count(1)
    expect(
      await decideLastAdmin(
        { ...activeAdmin, targetIsActiveAdmin: false, willDeactivate: true },
        counter,
      ),
    ).toEqual({ ok: true })
    expect(counter).not.toHaveBeenCalled()
  })
})

describe('accountWriteRefusal', () => {
  const err = (code: string, message = '', constraint?: string) => Object.assign(new Error(message), { code, constraint })

  it('answers a database refusal with a fixed message, never the raw text', () => {
    const raw = 'account_roles_check_grant: internal detail about trigger xyz'
    const r = accountWriteRefusal(err('P0001', raw))
    expect(r).toEqual({ status: 403, message: 'This change is not allowed.' })
    expect(accountWriteRefusal(err('42501', 'only an owner grants the owner role'))?.message).toBe('Only an owner can make someone an owner.')
    expect(accountWriteRefusal(err('42501', 'the last owner cannot be removed: grant owner to someone else first'))?.status).toBe(409)
  })

  it('maps an MSP account without its pairing, an unknown row and a taken one', () => {
    expect(accountWriteRefusal(err('23514', 'violates check', 'aegis_account_details_msp_needs_pairing'))?.status).toBe(400)
    expect(accountWriteRefusal(err('23503', 'violates foreign key'))?.status).toBe(404)
    expect(accountWriteRefusal(err('23505', 'duplicate key'))?.status).toBe(409)
  })

  it('leaves anything else to a 500', () => {
    expect(accountWriteRefusal(new Error('connection reset'))).toBeNull()
  })
})
