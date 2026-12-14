/**
 * Document and department writes need their permission, against a real
 * database built the way a fresh install builds it. Runs only when
 * AEGIS_TEST_DATABASE_URL is set (the CI database job); everything happens
 * in one transaction that is rolled back.
 *
 *   - Creating, changing and attaching to documents and folders needs
 *     documents:write; deleting them needs documents:delete; creating a
 *     department needs departments:write, like changing one.
 *   - A staff role an admin made without those permissions is refused.
 *   - The technician starting role holds documents:write and
 *     documents:delete, so technicians keep maintaining documentation; it
 *     does not hold departments:write (department structure is admin work).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import pg from 'pg'

const h = vi.hoisted(() => ({
  db: null as unknown as import('pg').Client,
  orgId: '',
  viewer: null as null | { account: string; email: string },
  accounts: new Map<string, string>(),
  savepoint: 0,
}))

vi.mock('@/lib/db', () => {
  const run = (sql: string, params?: unknown[]) => h.db.query(sql, params as unknown[])
  const client = () => {
    const name = `route_tx_${++h.savepoint}`
    return {
      query: (sql: string, params?: unknown[]) => {
        const s = sql.trim().toUpperCase()
        if (s === 'BEGIN') return run(`SAVEPOINT ${name}`)
        if (s === 'COMMIT') return run(`RELEASE SAVEPOINT ${name}`)
        if (s === 'ROLLBACK') return run(`ROLLBACK TO SAVEPOINT ${name}`)
        return run(sql, params)
      },
      release: () => {},
    }
  }
  return {
    pool: { query: run, connect: async () => client() },
    query: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows,
    queryOne: async (sql: string, params?: unknown[]) => (await run(sql, params)).rows[0] ?? null,
  }
})
vi.mock('@/lib/auth', () => ({
  auth: {
    api: {
      getSession: async () => (h.viewer ? { user: { id: h.viewer.account, email: h.viewer.email } } : null),
    },
  },
}))
vi.mock('@/lib/org', () => ({
  getOrgId: async () => h.orgId,
  getUserId: async (email: string) => {
    const id = h.accounts.get(email)
    if (!id) throw new Error('no account')
    return id
  },
  getAuthContext: async () =>
    h.viewer
      ? { session: { user: { id: h.viewer.account, email: h.viewer.email } }, userId: h.viewer.account, orgId: h.orgId }
      : null,
}))
vi.mock('@/lib/storage', async () => {
  const actual = await vi.importActual<typeof import('@/lib/storage')>('@/lib/storage')
  return { ...actual, uploadFile: async () => {}, deleteFile: async () => {} }
})
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => '127.0.0.1' }))

import { grantBootstrapOwner, saveRolePermissions, setAccountRoles, syncBuiltInRoles } from '@/lib/role-store'
import * as documents from './route'
import * as documentOne from './[id]/route'
import * as attachments from './[id]/attachments/route'
import * as attachmentOne from './[id]/attachments/[attachmentId]/route'
import * as folders from './folders/route'
import * as folderOne from './folders/[id]/route'
import * as departments from '../departments/route'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

type Who = 'owner' | 'technician' | 'staffNoDocs' | 'docWriter'

suite('document and department writes need their permission (database)', () => {
  const people = {} as Record<Who, { account: string; email: string }>
  let docId = ''
  let folderId = ''
  let attachmentId = ''

  const as = (who: Who) => { h.viewer = people[who] }
  const req = (path: string, init?: { method?: string; json?: unknown }) =>
    new NextRequest('https://aegis.example' + path, {
      method: init?.method ?? 'GET',
      headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
      body: init?.json === undefined ? undefined : JSON.stringify(init.json),
    })
  const params = <T,>(p: T) => ({ params: Promise.resolve(p) })

  async function roleId(name: string): Promise<string> {
    const r = await h.db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [h.orgId, name])
    return r.rows[0].id
  }

  async function customRole(name: string, permissions: string[]) {
    const r = await h.db.query(
      `INSERT INTO roles (organization_id, name, description, is_built_in) VALUES ($1, $2, $2, false) RETURNING id`,
      [h.orgId, name],
    )
    await saveRolePermissions(h.db, r.rows[0].id, { permissions, ticket_access: 'team' })
    return name
  }

  async function person(name: string, role: string, granter: string | null) {
    const email = `${name}@docwrites.test`
    const p = await h.db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [h.orgId, name, email],
    )
    const a = await h.db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [h.orgId, p.rows[0].id, email],
    )
    const account = a.rows[0].id as string
    if (granter === null) await grantBootstrapOwner(h.db, h.orgId, account)
    else await setAccountRoles(h.db, account, [await roleId(role)], granter)
    h.accounts.set(email, account)
    return { account, email }
  }

  // Each write, against the document, folder and attachment made in beforeAll.
  const WRITES: Record<string, { permission: string; call: () => Promise<Response> }> = {
    'POST /documents': {
      permission: 'documents:write',
      call: () => documents.POST(req('/api/v1/documents', { method: 'POST', json: { title: 'New doc' } })),
    },
    'PUT /documents/[id]': {
      permission: 'documents:write',
      call: () => documentOne.PUT(req(`/api/v1/documents/${docId}`, { method: 'PUT', json: { title: 'Renamed' } }), params({ id: docId })),
    },
    'DELETE /documents/[id]': {
      permission: 'documents:delete',
      call: () => documentOne.DELETE(req(`/api/v1/documents/${docId}`, { method: 'DELETE' }), params({ id: docId })),
    },
    'POST /documents/[id]/attachments': {
      permission: 'documents:write',
      call: () => attachments.POST(req(`/api/v1/documents/${docId}/attachments`, { method: 'POST', json: {} }), params({ id: docId })),
    },
    'DELETE /documents/[id]/attachments/[attachmentId]': {
      permission: 'documents:delete',
      call: () => attachmentOne.DELETE(
        req(`/api/v1/documents/${docId}/attachments/${attachmentId}`, { method: 'DELETE' }),
        params({ id: docId, attachmentId }),
      ),
    },
    'POST /documents/folders': {
      permission: 'documents:write',
      call: () => folders.POST(req('/api/v1/documents/folders', { method: 'POST', json: { name: 'New folder' } })),
    },
    'PUT /documents/folders/[id]': {
      permission: 'documents:write',
      call: () => folderOne.PUT(req(`/api/v1/documents/folders/${folderId}`, { method: 'PUT', json: { name: 'Renamed' } }), params({ id: folderId })),
    },
    'DELETE /documents/folders/[id]': {
      permission: 'documents:delete',
      call: () => folderOne.DELETE(req(`/api/v1/documents/folders/${folderId}`, { method: 'DELETE' }), params({ id: folderId })),
    },
    'POST /departments': {
      permission: 'departments:write',
      call: () => departments.POST(req('/api/v1/departments', { method: 'POST', json: { name: 'Facilities' } })),
    },
  }

  async function attempt(fn: () => Promise<Response>): Promise<Response> {
    await h.db.query('SAVEPOINT attempt')
    try {
      return await fn()
    } finally {
      await h.db.query('ROLLBACK TO SAVEPOINT attempt')
    }
  }

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    const org = await h.db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('Doc writes test', now()) RETURNING id`)
    h.orgId = org.rows[0].id
    await syncBuiltInRoles(h.db, h.orgId)

    people.owner = await person('olive', 'owner', null)
    people.technician = await person('tara', 'technician', people.owner.account)
    people.staffNoDocs = await person('sam', await customRole('Service desk', ['tickets:write']), people.owner.account)
    people.docWriter = await person('dina', await customRole('Doc writers', ['documents:write']), people.owner.account)

    const f = await h.db.query(
      `INSERT INTO folders (organization_id, name) VALUES ($1, 'Runbooks') RETURNING id`,
      [h.orgId],
    )
    folderId = f.rows[0].id
    const d = await h.db.query(
      `INSERT INTO documents (organization_id, title, folder_id, created_by) VALUES ($1, 'Backup runbook', $2, $3) RETURNING id`,
      [h.orgId, folderId, people.owner.account],
    )
    docId = d.rows[0].id
    const a = await h.db.query(
      `INSERT INTO document_attachments (organization_id, document_id, file_name, file_type, file_size, storage_key, uploaded_by)
       VALUES ($1, $2, 'a.txt', 'text/plain', 4, 'documents/a.txt', $3) RETURNING id`,
      [h.orgId, docId, people.owner.account],
    )
    attachmentId = a.rows[0].id
  })

  afterAll(async () => {
    if (!h.db) return
    await h.db.query('ROLLBACK')
    await h.db.end()
  })

  describe('a staff role without the permission is refused', () => {
    for (const [route, w] of Object.entries(WRITES)) {
      it(`${route} (${w.permission}): 403`, async () => {
        as('staffNoDocs')
        const res = await attempt(w.call)
        expect(res.status).toBe(403)
      })
    }
  })

  it('documents:write alone does not delete', async () => {
    as('docWriter')
    expect((await attempt(WRITES['POST /documents'].call)).status).toBe(201)
    expect((await attempt(WRITES['DELETE /documents/[id]'].call)).status).toBe(403)
    expect((await attempt(WRITES['DELETE /documents/folders/[id]'].call)).status).toBe(403)
  })

  describe('a technician still maintains documents', () => {
    it('creates, changes and deletes documents and folders', async () => {
      as('technician')
      for (const route of ['POST /documents', 'PUT /documents/[id]', 'POST /documents/folders', 'PUT /documents/folders/[id]',
        'DELETE /documents/[id]', 'DELETE /documents/[id]/attachments/[attachmentId]']) {
        const res = await attempt(WRITES[route].call)
        expect(res.status, route).toBeLessThan(300)
      }
    })

    it('does not create a department', async () => {
      as('technician')
      expect((await attempt(WRITES['POST /departments'].call)).status).toBe(403)
    })
  })

  it('an administrator creates a department', async () => {
    as('owner')
    expect((await attempt(WRITES['POST /departments'].call)).status).toBe(201)
  })
})
