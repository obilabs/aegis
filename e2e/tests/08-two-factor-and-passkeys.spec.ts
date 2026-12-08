/**
 * My Account: two-factor sign-in with an authenticator app, and passkeys.
 *
 * The code an authenticator app would show is computed here from the setup
 * key, and Chrome's virtual authenticator stands in for a fingerprint reader
 * or security key. Everything goes through the bundled nginx.
 */
import { test, type Page } from '@playwright/test'
import { createHmac } from 'crypto'
import { ADMIN, expect, expectPortalRendered, shot } from './helpers'

test.describe.configure({ mode: 'serial' })

/** RFC 6238 code for an otpauth:// URI, as an authenticator app would show it. */
function totpCode(otpauthUri: string, at = Date.now()): string {
  const secret = new URL(otpauthUri.replace('otpauth://', 'http://x/')).searchParams.get('secret')!
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'
  let bits = ''
  for (const c of secret.toUpperCase().replace(/=+$/, '')) bits += alphabet.indexOf(c).toString(2).padStart(5, '0')
  const key = Buffer.alloc(Math.floor(bits.length / 8))
  for (let i = 0; i < key.length; i++) key[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2)
  const counter = Buffer.alloc(8)
  counter.writeUInt32BE(Math.floor(at / 30_000), 4)
  const h = createHmac('sha1', key).update(counter).digest()
  const o = h[19] & 15
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

/**
 * Password sign-in on /portal/login. Sign-in allows five tries a minute per
 * address and earlier specs sign in too, so wait the minute out once if asked.
 */
async function submitPassword(page: Page) {
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto('/portal/login')
    await page.getByLabel('Email address').fill(ADMIN.email)
    await page.getByLabel('Password', { exact: true }).fill(ADMIN.password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    const outcome = await Promise.race([
      page.waitForURL(/\/portal\/(?!login)/, { timeout: 45_000 }).then(() => 'moved' as const),
      page.getByText(/too many requests/i).waitFor({ timeout: 45_000 }).then(() => 'limited' as const),
    ])
    if (outcome === 'moved') return
    await page.waitForTimeout(61_000)
  }
  throw new Error('sign-in stayed rate-limited')
}

async function signOutHere(page: Page) {
  await page.context().clearCookies()
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
}

async function openMyAccount(page: Page) {
  await page.goto('/portal/account')
  await expect(page.getByRole('heading', { name: 'My Account', level: 1 })).toBeVisible({ timeout: 30_000 })
}

test('two-factor turns on from My Account, sign-in then asks for a code, and it turns off again', async ({ page }) => {
  test.setTimeout(300_000)
  await submitPassword(page)
  await expectPortalRendered(page)
  await openMyAccount(page)
  const section = page.locator('section.two-factor')
  await expect(section.getByText('Off', { exact: true })).toBeVisible()

  await section.getByRole('button', { name: 'Turn on', exact: true }).click()
  await page.locator('#tf-password').fill(ADMIN.password)
  const [enabled] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/auth/two-factor/enable')),
    page.getByRole('button', { name: 'Continue', exact: true }).click(),
  ])
  expect(enabled.status()).toBe(200)
  const uri = (await enabled.json()).totpURI as string
  expect(uri).toMatch(/^otpauth:\/\/totp\//)

  const turnedOnWindow = Math.floor(Date.now() / 30_000)
  await page.locator('#tf-code').fill(totpCode(uri))
  const [verified] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/auth/two-factor/verify-totp')),
    page.getByRole('dialog').getByRole('button', { name: 'Turn on', exact: true }).click(),
  ])
  expect(verified.status(), 'the answer must reach the browser through nginx').toBe(200)
  await expect(page.getByText('Two-factor authentication is on.')).toBeVisible()
  await expect(page.locator('.two-factor-codes code')).toHaveCount(10)
  await shot(page, '08-two-factor-backup-codes')
  await page.getByRole('button', { name: 'Done', exact: true }).click()

  await page.reload()
  await expect(page.locator('section.two-factor').getByText('On', { exact: true })).toBeVisible({ timeout: 30_000 })

  // A cold sign-in now asks for a code after the password.
  await signOutHere(page)
  await submitPassword(page)
  await page.waitForURL(/\/portal\/two-factor/, { timeout: 30_000 })
  // Not the code from the minute it was turned on: a code is accepted once.
  const sameWindow = Math.floor(Date.now() / 30_000) === turnedOnWindow
  const code = totpCode(uri, sameWindow ? Date.now() + 30_000 : Date.now())
  await page.locator('#code').fill(code)
  await page.getByRole('button', { name: 'Verify', exact: true }).click()
  await page.waitForURL(/\/portal\/dashboard/, { timeout: 30_000 })
  await expectPortalRendered(page)

  // Off again, so later runs sign in with a password only.
  await openMyAccount(page)
  await page.locator('section.two-factor').getByRole('button', { name: 'Turn off', exact: true }).click()
  await page.locator('#tf-password').fill(ADMIN.password)
  await page.getByRole('dialog').getByRole('button', { name: 'Turn off', exact: true }).click()
  await expect(page.locator('section.two-factor').getByText('Off', { exact: true })).toBeVisible({ timeout: 30_000 })
})

test('a passkey added in My Account signs in without a password, and a removed one is refused', async ({ page, context }) => {
  test.setTimeout(300_000)
  const cdp = await context.newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true },
  })

  await submitPassword(page)
  await expectPortalRendered(page)
  await openMyAccount(page)
  await expect(page.getByText('No passkeys yet.')).toBeVisible({ timeout: 30_000 })

  await page.getByRole('button', { name: 'Add a passkey' }).click()
  await page.locator('#pk-name').fill('E2E key')
  await page.getByRole('button', { name: 'Add passkey', exact: true }).click()
  const item = page.locator('.two-factor-passkey-list li')
  await expect(item).toHaveCount(1, { timeout: 30_000 })
  await expect(item).toContainText('E2E key')
  expect((await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials).toHaveLength(1)
  await page.reload()
  await expect(page.locator('.two-factor-passkey-list li')).toHaveCount(1, { timeout: 30_000 })
  await shot(page, '08-passkey-added')

  // Signed out, then in with the passkey alone. The same page keeps the
  // virtual authenticator, so clear the session rather than open a new page.
  await signOutHere(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await page.waitForURL(/\/portal\/(?!login)/, { timeout: 45_000 })
  await expectPortalRendered(page)
  await openMyAccount(page)
  await expect(page.getByText(ADMIN.email)).toBeVisible()

  // Removed, it no longer signs anyone in.
  await page.getByRole('button', { name: 'Remove E2E key' }).click()
  await expect(page.getByText('No passkeys yet.')).toBeVisible({ timeout: 30_000 })
  await signOutHere(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click()
  await expect(page.getByText(/passkey/i).and(page.locator('.text-red-400'))).toBeVisible({ timeout: 30_000 })
  await expect(page).toHaveURL(/\/($|\?)/)
})
