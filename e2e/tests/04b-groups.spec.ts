/**
 * Groups: the built-in All staff group is read-only and holds the staff; an
 * admin makes a hand-picked group, adds and removes a member (the removal is
 * in the audit log), and publishes an article only All staff may read.
 */
import { test } from '@playwright/test'
import { ADMIN, TECH, authFile, expect, expectPortalRendered, shot, sql, uniq, watchPage } from './helpers'

test.describe.configure({ mode: 'serial' })

test('All staff is built in; a hand-picked group takes and loses a member', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: authFile('admin') })
  const page = await admin.newPage()
  const w = watchPage(page, '04b groups')

  await page.goto('/portal/groups')
  await expectPortalRendered(page)
  await page.getByRole('button', { name: /All staff/ }).click()
  const detail = page.getByTestId('group-detail')
  await expect(detail.getByRole('heading', { name: 'All staff', level: 2 })).toBeVisible()
  await expect(detail.getByText('Built in')).toBeVisible()
  await expect(detail.getByText(/External contacts.*are never in it/)).toBeVisible()
  await expect(detail.getByText(ADMIN.email)).toBeVisible()
  await expect(detail.getByText(TECH.email)).toBeVisible()
  await expect(detail.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  await expect(detail.getByRole('button', { name: 'Edit' })).toHaveCount(0)
  await shot(page, '14-groups-all-staff')

  // A hand-picked group.
  const name = `Night shift ${uniq()}`
  await page.getByRole('button', { name: 'New people group' }).click()
  await page.locator('#group-name').fill(name)
  await page.getByRole('button', { name: 'Picked by hand' }).click()
  const created = page.waitForResponse((r) => r.url().endsWith('/api/portal/groups') && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Create group' }).click()
  expect((await created).status()).toBe(201)
  await expect(page.getByRole('heading', { name, level: 2 })).toBeVisible()

  const picker = page.getByLabel('Member to add')
  await picker.click()
  await expect(picker.locator('option', { hasText: TECH.email })).toHaveCount(1)
  await picker.selectOption({ label: (await picker.locator('option', { hasText: TECH.email }).textContent())! })
  const added = page.waitForResponse((r) => /\/members$/.test(r.url()) && r.request().method() === 'POST')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  expect((await added).status()).toBe(201)
  const row = page.getByRole('listitem').filter({ hasText: TECH.email })
  await expect(row).toBeVisible()

  const removed = page.waitForResponse((r) => /\/members\/[0-9a-f-]+$/.test(r.url()) && r.request().method() === 'DELETE')
  await row.getByRole('button', { name: 'Remove' }).click()
  expect((await removed).status()).toBe(204)
  await expect(page.getByRole('listitem').filter({ hasText: TECH.email })).toHaveCount(0)

  expect(sql(
    `SELECT count(*) FROM audit_logs WHERE action = 'group_member.remove' AND target_name = '${name}'`,
  )).toBe('1')
  expect(sql(`SELECT count(*) FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE g.name = '${name}'`)).toBe('0')

  // Deleting the hand-picked group.
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  const deleted = page.waitForResponse((r) => /\/api\/portal\/groups\/[0-9a-f-]+$/.test(r.url()) && r.request().method() === 'DELETE')
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  expect((await deleted).status()).toBe(204)
  expect(sql(`SELECT count(*) FROM groups WHERE name = '${name}'`)).toBe('0')

  expect(w.serverErrors()).toEqual([])
  w.flush()
  await admin.close()
})

test('an article for All staff: a staff member reads it, nobody signed out does', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: authFile('admin') })
  const page = await admin.newPage()
  const w = watchPage(page, '04b staff article')

  const title = `Staff handbook ${uniq()}`
  await page.goto('/portal/kb/new')
  await expectPortalRendered(page)
  await page.locator('#title').fill(title)
  await page.locator('#summary').fill('For employees only.')
  await page.locator('#content').fill('## Holidays\n\nBook leave two weeks ahead.')
  const category = page.locator('#category')
  await category.selectOption({ index: 1 })
  await page.locator('#visibility').selectOption('private')
  await page.getByRole('button', { name: 'Select groups...' }).click()
  await page.getByRole('button', { name: 'All staff (every employee)' }).click()
  const saved = page.waitForResponse((r) => /\/api\/portal\/kb\/articles/.test(r.url()) && ['POST', 'PUT', 'PATCH'].includes(r.request().method()))
  await page.getByRole('button', { name: 'Publish' }).click()
  const res = await saved
  expect(res.status(), await res.text()).toBeLessThan(300)
  await page.waitForURL((url) => url.pathname.startsWith('/portal/kb') && !url.pathname.endsWith('/new'), {
    timeout: 30_000,
    waitUntil: 'commit',
  })
  const slug = sql(`SELECT slug FROM kb_articles WHERE title = '${title}'`)
  expect(sql(
    `SELECT a.visibility || '/' || g.name FROM kb_articles a JOIN groups g ON g.id = ANY (a.visible_to_groups) WHERE a.slug = '${slug}'`,
  )).toBe('private/All staff')
  const categorySlug = sql(`SELECT c.slug FROM kb_articles a JOIN kb_categories c ON c.id = a.category_id WHERE a.slug = '${slug}'`)
  const articleUrl = `/portal/kb/${categorySlug}/${slug}`
  w.flush()
  await admin.close()

  // The technician is a staff person, so All staff includes them.
  expect(sql(`SELECT p.person_type FROM people p JOIN accounts a ON a.person_id = p.id WHERE a.email = '${TECH.email}'`)).toBe('staff')
  const tech = await browser.newContext({ storageState: authFile('tech') })
  const tp = await tech.newPage()
  const tw = watchPage(tp, '04b staff article tech')
  await tp.goto(articleUrl)
  await expect(tp.getByRole('heading', { name: title })).toBeVisible()
  await expect(tp.getByText('Book leave two weeks ahead.')).toBeVisible()
  await shot(tp, '15-all-staff-article')
  expect(tw.serverErrors()).toEqual([])
  tw.flush()
  await tech.close()

  // Not on the public knowledge base.
  const anon = await browser.newContext()
  const pub = await anon.newPage()
  const got = await pub.request.get(`/api/v1/kb/public/article/${slug}`)
  expect([401, 403, 404]).toContain(got.status())
  await anon.close()
})
