/**
 * A second administrator (an account granted the admin role after
 * setup) has the same access as the first one, including the admin-only
 * settings routes.
 */
import { test } from '@playwright/test'
import { ORIGIN, authFile, expect, expectPortalRendered, generatedPassword, shot, signIn } from './helpers'

test.describe.configure({ mode: 'serial' })

const SECOND = { first: 'Sam', last: 'Second', email: 'second-admin@e2e.example.com' }

const ADMIN_ONLY_APIS = [
  '/api/v1/settings/data-retention',
  '/api/v1/settings/organization-domains',
  '/api/v1/settings/ai/config',
  // Deleted people: an administrator only (a staff role lists current people).
  '/api/v1/people?include_deleted=true',
  '/api/v1/admin/settings',
  '/api/v1/people/trash',
]

test('an admin grants the admin role to another account, which then reaches admin settings', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: authFile('admin') })
  const hdr = { origin: ORIGIN }

  // Account creation never carries the admin role: create, then grant.
  const created = await admin.request.post('/api/v1/accounts/invitations', {
    headers: hdr,
    data: { email: SECOND.email, first_name: SECOND.first, last_name: SECOND.last },
  })
  expect(created.status(), await created.text()).toBe(201)
  const { account, set_password_url: setPasswordUrl } = (await created.json()).data
  const roles = (await (await admin.request.get('/api/v1/roles')).json()).data as Array<{ id: string; name: string }>
  const systemAdmin = roles.find((r) => r.name === 'admin')!
  const granted = await admin.request.post(`/api/v1/accounts/${account.id}/roles`, { headers: hdr, data: { role_id: systemAdmin.id } })
  expect(granted.status(), await granted.text()).toBe(201)
  await admin.close()

  // The new admin sets a password and signs in.
  const ctx = await browser.newContext()
  const page = await ctx.newPage()
  const password = generatedPassword('pw.second-admin')
  await page.goto(setPasswordUrl)
  const pw = page.locator('input[type=password]')
  await pw.nth(0).fill(password)
  await pw.nth(1).fill(password)
  await page.getByRole('button', { name: 'Set password' }).click()
  await page.waitForURL(/\/portal\/login/, { timeout: 30_000 })
  await signIn(page, SECOND.email, password)

  // There is no Better Auth role (no admin plugin); access comes from the account's roles.
  const session = await (await page.request.get('/api/auth/get-session')).json()
  expect(session.user.role).not.toBe('admin')

  for (const path of ADMIN_ONLY_APIS) {
    expect((await page.request.get(path)).status(), path).toBe(200)
  }
  // Core's settings.email.get: an administrator gets past the check, and
  // with nothing saved yet the settings are 404 (a member gets 403).
  expect((await page.request.get('/api/v1/settings/email')).status(), '/api/v1/settings/email').toBe(404)

  await page.goto('/portal/settings')
  await expect(page).toHaveURL(/\/portal\/settings$/)
  await expectPortalRendered(page)
  await expect(page.locator('aside').first().getByRole('link', { name: 'Settings', exact: true })).toBeVisible()
  await page.goto('/portal/settings/email')
  await expect(page).toHaveURL(/\/portal\/settings\/email$/)
  await expect(page.getByText(/Admin access required|Forbidden/)).toHaveCount(0)
  await shot(page, '17-second-admin-settings')
  await ctx.close()
})
