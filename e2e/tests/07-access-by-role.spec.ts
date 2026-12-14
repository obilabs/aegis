/**
 * Access by role: what an end user, a technician and an admin can reach,
 * through the API and in the browser. Runs after the earlier specs, which
 * created the three accounts and some records.
 */
import { test } from '@playwright/test'
import { ADMIN, ORIGIN, authFile, expect, mustState, saveState, uniq } from './helpers'

test.describe.configure({ mode: 'serial' })

const ORG_LISTS = [
  '/api/v1/assets',
  '/api/v1/companies',
  '/api/v1/people',
  '/api/v1/accounts',
  '/api/v1/accounts/roles',
  '/api/v1/departments',
  '/api/v1/locations',
  '/api/v1/locations?type=site',
  '/api/v1/credentials',
  '/api/v1/credentials/categories',
  '/api/v1/domains',
  '/api/v1/certificates',
  '/api/v1/networks',
  '/api/v1/job-titles',
  '/api/v1/employment-types',
  '/api/v1/reports/ticket-summary',
  '/api/v1/queue/stats',
  '/api/v1/policies',
  '/api/v1/roles',
]

/**
 * A restricted folder, a document inside it, and an attachment on that
 * document. Created by the admin so the end-user test below can prove none of
 * it is reachable: not the folder, not its access-control rows, not the
 * attachment list of a document it holds.
 */
test('admin: a restricted folder with a document and an attachment', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: authFile('admin') })
  const r = ctx.request
  const hdr = { origin: ORIGIN }

  const folderRes = await r.post('/api/v1/documents/folders', {
    headers: hdr,
    data: { name: `Restricted ${uniq()}`, description: 'Admins only' },
  })
  expect(folderRes.status()).toBe(201)
  const folderId = (await folderRes.json()).data.folder.id

  const permRes = await r.put(`/api/v1/documents/folders/${folderId}/permissions`, {
    headers: hdr,
    data: { isRestricted: true, permissions: [{ role: 'admin', permission: 'manage' }] },
  })
  expect(permRes.status()).toBe(200)

  const docRes = await r.post('/api/v1/documents', {
    headers: hdr,
    data: { title: `Restricted doc ${uniq()}`, content: 'secret', folderId },
  })
  expect(docRes.status()).toBe(201)
  const docId = (await docRes.json()).data.document.id

  const attachRes = await r.post(`/api/v1/documents/${docId}/attachments`, {
    headers: hdr,
    multipart: { file: { name: 'payroll.txt', mimeType: 'text/plain', buffer: Buffer.from('secret') } },
  })
  expect(attachRes.status()).toBe(201)

  // The admin does see all of it.
  expect((await r.get(`/api/v1/documents/folders/${folderId}`)).status()).toBe(200)
  expect((await r.get(`/api/v1/documents/${docId}/attachments`)).status()).toBe(200)

  saveState({ restrictedFolderId: folderId, restrictedDocId: docId })
  await ctx.close()
})

test('end user: own tickets and KB only; organization records refused', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: authFile('enduser') })
  const r = ctx.request
  const hdr = { origin: ORIGIN }

  for (const path of ORG_LISTS) {
    expect((await r.get(path)).status(), path).toBe(403)
  }
  for (const [path, id] of [
    ['/api/v1/assets', mustState('assetId')],
    ['/api/v1/companies', mustState('companyId')],
    ['/api/v1/people', mustState('contactId')],
  ]) {
    expect((await r.get(`${path}/${id}`)).status(), `${path}/${id}`).toBe(403)
  }

  // Creating organization records is refused.
  expect((await r.post('/api/v1/companies', { headers: hdr, data: { name: 'Nope Ltd' } })).status()).toBe(403)
  expect((await r.post('/api/v1/assets', { headers: hdr, data: { name: 'Nope' } })).status()).toBe(403)
  expect((await r.post('/api/v1/people', { headers: hdr, data: { first_name: 'N', last_name: 'O' } })).status()).toBe(403)
  expect((await r.post('/api/v1/departments', { headers: hdr, data: { name: 'Nope' } })).status()).toBe(403)
  expect((await r.post('/api/v1/accounts/invitations', {
    headers: hdr, data: { email: 'nope@e2e.example.com', first_name: 'N', last_name: 'O' },
  })).status()).toBe(403)
  const form = { file: { name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('x') } }
  expect((await r.post('/api/v1/documents/00000000-0000-0000-0000-000000000000/attachments', { headers: hdr, multipart: form })).status()).toBe(403)

  // Entity search: KB articles only.
  expect((await r.get('/api/v1/search?type=contact&q=a')).status()).toBe(403)
  expect((await r.get('/api/v1/search?type=credential&q=a')).status()).toBe(403)
  expect((await r.get('/api/v1/search?type=kb_article&q=a')).status()).toBe(200)

  // Someone else's ticket: every sub-route reads as not found.
  const other = mustState('ticketId')
  for (const sub of ['', '/sla', '/tasks', '/links', '/history', '/attachments']) {
    expect((await r.get(`/api/v1/tickets/${other}${sub}`)).status(), `ticket${sub}`).toBe(404)
  }
  // Own ticket: can read it, but not claim it or edit its tasks.
  const own = mustState('endUserTicketId')
  expect((await r.get(`/api/v1/tickets/${own}/sla`)).status()).toBe(200)
  expect((await r.post(`/api/v1/tickets/${own}/claim`, { headers: hdr })).status()).toBe(403)
  expect((await r.post(`/api/v1/tickets/${own}/tasks`, { headers: hdr, data: { title: 'x' } })).status()).toBe(403)

  // Settings APIs refuse.
  expect((await r.get('/api/v1/settings/categories')).status()).toBe(403)

  // Tickets: the end user lists and counts only their own (their role's
  // ticket access, as on the ticket pages) and cannot reassign one.
  const mine = await r.get('/api/v1/tickets?limit=500')
  expect(mine.status()).toBe(200)
  const mineIds = ((await mine.json()).data as Array<{ id: string }>).map((t) => t.id)
  expect(mineIds).toContain(own)
  expect(mineIds, "someone else's ticket was listed").not.toContain(other)
  const counts = await r.get('/api/v1/tickets/counts')
  expect(counts.status()).toBe(200)
  expect((await counts.json()).data.total, 'counts include tickets the end user cannot see').toBe(mineIds.length)
  expect((await r.patch(`/api/v1/tickets/${own}`, { headers: hdr, data: { assigned_to: '' } })).status()).toBe(403)

  // The other integration endpoints check a session's role like an API key's
  // scopes: the end user's role has none of these permissions, and the MTP
  // endpoints take a pairing key only.
  for (const path of ['/api/v1/people/counts?by=company', '/api/v1/assets', '/api/v1/mtp/tickets']) {
    expect((await r.get(path)).status(), path).toBe(403)
  }

  // A restricted folder, its access-control rows and the attachment list of a
  // document inside it are all metadata an end user must not see.
  const folderId = mustState('restrictedFolderId')
  const docId = mustState('restrictedDocId')

  const folders = await r.get('/api/v1/documents/folders')
  expect(folders.status()).toBe(200)
  const listed = (await folders.json()).data as Array<{ id: string; name: string }>
  expect(listed.map((f) => f.id), 'restricted folder listed to an end user').not.toContain(folderId)

  // The folder detail (which carries folder_permissions) is staff-only.
  expect((await r.get(`/api/v1/documents/folders/${folderId}`)).status()).toBe(403)

  // The document and its attachment metadata read as not found.
  expect((await r.get(`/api/v1/documents/${docId}`)).status()).toBe(404)
  expect((await r.get(`/api/v1/documents/${docId}/attachments`)).status()).toBe(404)

  // And it is absent from the document list the portal page renders.
  const docs = await r.get('/api/v1/documents')
  expect(docs.status()).toBe(200)
  const body = (await docs.json()).data
  expect((body.documents as Array<{ id: string }>).map((d) => d.id)).not.toContain(docId)
  expect((body.folders as Array<{ id: string }>).map((f) => f.id)).not.toContain(folderId)

  await ctx.close()
})

test('technician: works tickets and records; no settings', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: authFile('tech') })
  const r = ctx.request
  for (const path of ['/api/v1/assets', '/api/v1/companies', '/api/v1/people', '/api/v1/accounts/names', '/api/v1/departments', '/api/v1/reports/ticket-summary']) {
    expect((await r.get(path)).status(), path).toBe(200)
  }
  expect((await r.get('/api/v1/search?type=contact&q=a')).status()).toBe(200)
  // The versioned API: the technician's role reads tickets, limited to its
  // ticket access (team). A ticket the end user raises, assigned to nobody,
  // is outside it; the admin sees it.
  const endUser = await browser.newContext({ storageState: authFile('enduser') })
  const raised = await endUser.request.post('/api/v1/tickets', {
    headers: { origin: ORIGIN },
    data: { subject: `Outside the team ${uniq()}`, description: 'Not assigned to anyone.' },
  })
  expect(raised.status()).toBe(201)
  const outsideId = (await raised.json()).data.id as string
  await endUser.close()
  saveState({ outsideTeamTicketId: outsideId })
  const v1 = await r.get('/api/v1/tickets?limit=500')
  expect(v1.status()).toBe(200)
  const v1Ids = ((await v1.json()).data as Array<{ id: string }>).map((t) => t.id)
  expect(v1Ids, "a ticket outside the technician's team was listed").not.toContain(outsideId)
  expect((await r.get('/api/v1/people?include_deleted=true')).status()).toBe(403)
  // Counts over every ticket need access to every ticket; the technician's is team.
  expect((await r.get('/api/v1/tickets/counts?by=company')).status()).toBe(403)
  expect((await r.get('/api/v1/mtp/tickets')).status()).toBe(403)
  // Settings stay admin. The technician lists account names (staff, for the
  // assignee and other pickers), but the account list with its status and
  // sign-in details and one account's details need accounts:read, and
  // changing one needs accounts:write.
  const accounts = (await (await r.get('/api/v1/accounts/names')).json()).data as Array<{ id: string; email: string; status?: string }>
  const admin = accounts.find((a) => a.email === ADMIN.email)!
  expect(admin.status, 'the names list carries no account status').toBeUndefined()
  expect((await r.get('/api/v1/accounts')).status()).toBe(403)
  expect((await r.get('/api/v1/settings/master-data')).status()).toBe(403)
  expect((await r.get(`/api/v1/accounts/${admin.id}`)).status()).toBe(403)
  expect((await r.post(`/api/v1/accounts/${admin.id}/suspend`, { headers: { origin: ORIGIN }, data: { suspended_reason: 'x' } })).status()).toBe(403)
  expect((await r.get('/api/v1/providers')).status()).toBe(403)
  expect((await r.get('/api/v1/delegations')).status()).toBe(403)
  await ctx.close()
})

test('admin: settings and organization records available', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: authFile('admin') })
  for (const path of [...ORG_LISTS, '/api/v1/tickets/counts?by=person', '/api/v1/providers']) {
    expect((await ctx.request.get(path)).status(), path).toBe(200)
  }
  // An administrator's session sees every ticket through the versioned API.
  const v1 = await ctx.request.get('/api/v1/tickets?limit=500')
  expect(v1.status()).toBe(200)
  const v1Ids = ((await v1.json()).data as Array<{ id: string }>).map((t) => t.id)
  expect(v1Ids).toContain(mustState('outsideTeamTicketId'))
  await ctx.close()
})
