/**
 * A staff account with the accounts:write permission but no admin access can
 * manage accounts and still cannot reach admin: it cannot give anyone a role
 * (only an owner or admin grants roles, enforced by @obilabs/core in the
 * database), and it cannot change its own role at all.
 *
 * Principle 1 (lib/role-grants.ts): admin is bootstrapped once, then only
 * granted by an admin, and nobody changes their own role.
 */
import { test } from '@playwright/test'
import { ORIGIN, authFile, expect, generatedPassword, signIn } from './helpers'

test.describe.configure({ mode: 'serial' })

const MANAGER = { first: 'Mo', last: 'Manager', email: 'user-manager@e2e.example.com' }
const TARGET = { first: 'Tara', last: 'Target', email: 'grant-target@e2e.example.com' }

test('accounts:write without admin cannot grant roles, to others or to itself', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: authFile('admin') })
  const hdr = { origin: ORIGIN }

  // A non-admin staff role that may manage users.
  const roleRes = await admin.request.post('/api/settings/roles', {
    headers: hdr,
    data: {
      name: 'E2E User Manager',
      description: 'accounts:write permission, not an administrator',
      permissions: { permissions: ['accounts:read', 'accounts:write'], ticket_access: 'all' },
    },
  })
  expect(roleRes.status(), await roleRes.text()).toBe(201)
  const managerRoleId = (await roleRes.json()).role.id

  const roles = (await (await admin.request.get('/api/settings/roles')).json()).roles as Array<{
    id: string
    name: string
  }>
  const adminRoleId = roles.find((r) => r.name === 'admin')!.id
  const endUserRoleId = roles.find((r) => r.name === 'member')!.id

  // The manager account, and an unrelated account for it to act on.
  const made = async (who: typeof MANAGER, roleId: string) => {
    const res = await admin.request.post('/api/v1/accounts/invitations', {
      headers: hdr,
      data: { email: who.email, first_name: who.first, last_name: who.last, role_id: roleId },
    })
    expect(res.status(), await res.text()).toBe(201)
    return (await res.json()).data as { account: { id: string }; set_password_url: string }
  }
  const manager = await made(MANAGER, managerRoleId)
  const target = await made(TARGET, endUserRoleId)
  await admin.close()

  // The manager sets a password and signs in.
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const password = generatedPassword('pw.user-manager')
  await page.goto(manager.set_password_url)
  const pw = page.locator('input[type=password]')
  await pw.nth(0).fill(password)
  await pw.nth(1).fill(password)
  await page.getByRole('button', { name: 'Set password' }).click()
  await page.waitForURL(/\/portal\/login/, { timeout: 30_000 })
  await signIn(page, MANAGER.email, password)
  const r = page.request

  const perms = (await (await r.get('/api/v1/permissions')).json()).data
  expect(perms.adminAccess, 'the manager must not be an admin').toBe(false)
  expect(perms.permissions).toContain('accounts:write')

  // The permission does work on accounts: suspending a non-admin is accepted.
  expect(
    (await r.post(`/api/v1/accounts/${target.account.id}/suspend`, {
      headers: hdr,
      data: { suspended_reason: 'Left the company' },
    })).status(),
    'accounts:write may suspend a non-admin',
  ).toBe(200)

  // Giving someone a role is for an owner or admin only, even a non-admin role.
  const grantPlain = await r.post(`/api/v1/accounts/${target.account.id}/roles`, {
    headers: hdr,
    data: { role_id: managerRoleId },
  })
  expect(grantPlain.status(), await grantPlain.text()).toBe(403)
  // Taking a role away is the same rule.
  const revokePlain = await r.delete(`/api/v1/accounts/${target.account.id}/roles/${endUserRoleId}`, { headers: hdr })
  expect(revokePlain.status(), await revokePlain.text()).toBe(403)

  // Granting an administrator role to someone else is refused.
  const grantOther = await r.post(`/api/v1/accounts/${target.account.id}/roles`, {
    headers: hdr,
    data: { role_id: adminRoleId },
  })
  expect(grantOther.status(), await grantOther.text()).toBe(403)

  // Creating an account with an administrator role is refused as well.
  expect(
    (await r.post('/api/v1/accounts/invitations', {
      headers: hdr,
      data: { email: 'mo-admin@e2e.example.com', first_name: 'Mo', last_name: 'Admin', role_id: adminRoleId },
    })).status(),
  ).toBe(403)

  // Changing OWN role is refused, whether or not the new role is an admin one.
  for (const roleId of [adminRoleId, endUserRoleId]) {
    const own = await r.post(`/api/v1/accounts/${manager.account.id}/roles`, { headers: hdr, data: { role_id: roleId } })
    expect(own.status(), `own role grant ${roleId}: ${await own.text()}`).toBe(403)
  }
  const dropOwn = await r.delete(`/api/v1/accounts/${manager.account.id}/roles/${managerRoleId}`, { headers: hdr })
  expect(dropOwn.status(), `own role removal: ${await dropOwn.text()}`).toBe(403)

  // Nothing moved: the manager is still not an admin and still holds its role.
  const permsAfter = (await (await r.get('/api/v1/permissions')).json()).data
  expect(permsAfter.adminAccess).toBe(false)
  const session = await (await r.get('/api/auth/get-session?disableCookieCache=true')).json()
  expect(session.user.role).not.toBe('admin')

  await ctx.close()
})
