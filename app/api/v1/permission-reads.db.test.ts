/**
 * Reads and deletes that need a grantable permission, not just staff,
 * against a real database built the way a fresh install builds it. Runs only
 * when AEGIS_TEST_DATABASE_URL is set (the CI database job); everything
 * happens in one transaction that is rolled back.
 *
 *   - The account list (GET /accounts) needs accounts:read, like one account.
 *     Staff pickers read GET /accounts/names: id, person, name and email.
 *   - Deleting a knowledge base article needs kb:delete; kb:write (or being
 *     the author) is not enough. Technicians hold kb:delete.
 *   - The asset inventory and ticket summary reports need reports:read, like
 *     the other reports. Technicians hold reports:read.
 *   - Settings reads need settings:read, except the lists a technician's
 *     forms use: ticket categories, asset types and checklist templates.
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
// A handler that reads next/headers (ai/providers) runs outside a request here.
vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/audit', async () => {
  const actual = await vi.importActual<typeof import('@/lib/audit')>('@/lib/audit')
  return { ...actual, logAudit: () => {} }
})

import { grantBootstrapOwner, saveRolePermissions, setAccountRoles, syncBuiltInRoles } from '@/lib/role-store'
import * as accounts from './accounts/route'
import * as accountNames from './accounts/names/route'
import * as article from './kb/articles/[id]/route'
import * as assetInventory from './reports/asset-inventory/route'
import * as ticketSummary from './reports/ticket-summary/route'
import * as aiProviders from './settings/ai/providers/route'
import * as approvalWorkflows from './settings/approval-workflows/route'
import * as approvalWorkflow from './settings/approval-workflows/[id]/route'
import * as approvalSteps from './settings/approval-workflows/[id]/steps/route'
import * as assetModels from './settings/asset-models/route'
import * as assetTypes from './settings/asset-types/route'
import * as assetType from './settings/asset-types/[id]/route'
import * as assetSubtypes from './settings/asset-types/[id]/subtypes/route'
import * as catalog from './settings/catalog/route'
import * as categories from './settings/categories/route'
import * as checklistTemplates from './settings/checklist-templates/route'
import * as checklistTemplate from './settings/checklist-templates/[id]/route'
import * as delegationRules from './settings/delegation/rules/route'
import * as delegationTransfers from './settings/delegation/transfers/route'
import * as masterData from './settings/master-data/route'
import * as operatingSystems from './settings/operating-systems/route'
import * as organizationDomains from './settings/organization-domains/route'
import * as peopleRoles from './settings/people-roles/route'
import * as requestApprovals from './settings/request-approvals/route'
import * as services from './settings/services/route'
import * as service from './settings/services/[id]/route'
import * as license from './settings/services/[id]/licenses/[licenseId]/route'
import * as licenseDevices from './settings/services/[id]/licenses/[licenseId]/devices/route'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

type Who = 'owner' | 'technician' | 'reader' | 'member' | 'staffNoPerms' | 'settingsViewer' | 'kbWriter'

const ID = '00000000-0000-4000-8000-000000000001'
const ID2 = '00000000-0000-4000-8000-000000000002'

const req = (path: string, method = 'GET') =>
  new NextRequest('https://aegis.example' + path, { method, headers: { 'user-agent': 'vitest' } })
const params = <T,>(p: T) => ({ params: Promise.resolve(p) })

/** Settings reads that need settings:read. */
const SETTINGS_READS: Record<string, () => Promise<Response>> = {
  'ai/providers': () => aiProviders.GET(req('/api/v1/settings/ai/providers')),
  'approval-workflows': () => approvalWorkflows.GET(req('/api/v1/settings/approval-workflows')),
  'approval-workflows/[id]': () => approvalWorkflow.GET(req(`/api/v1/settings/approval-workflows/${ID}`), params({ id: ID })),
  'approval-workflows/[id]/steps': () => approvalSteps.GET(req(`/api/v1/settings/approval-workflows/${ID}/steps`), params({ id: ID })),
  'asset-models': () => assetModels.GET(req('/api/v1/settings/asset-models')),
  'asset-types/[id]': () => assetType.GET(req(`/api/v1/settings/asset-types/${ID}`), params({ id: ID })),
  'asset-types/[id]/subtypes': () => assetSubtypes.GET(req(`/api/v1/settings/asset-types/${ID}/subtypes`), params({ id: ID })),
  catalog: () => catalog.GET(req('/api/v1/settings/catalog')),
  'checklist-templates/[id]': () => checklistTemplate.GET(req(`/api/v1/settings/checklist-templates/${ID}`), params({ id: ID })),
  'delegation/rules': () => delegationRules.GET(req('/api/v1/settings/delegation/rules')),
  'delegation/transfers': () => delegationTransfers.GET(req('/api/v1/settings/delegation/transfers')),
  'master-data': () => masterData.GET(req('/api/v1/settings/master-data')),
  'operating-systems': () => operatingSystems.GET(req('/api/v1/settings/operating-systems')),
  'organization-domains': () => organizationDomains.GET(req('/api/v1/settings/organization-domains')),
  'people-roles': () => peopleRoles.GET(req('/api/v1/settings/people-roles')),
  'request-approvals': () => requestApprovals.GET(req('/api/v1/settings/request-approvals')),
  services: () => services.GET(req('/api/v1/settings/services')),
  'services/[id]': () => service.GET(req(`/api/v1/settings/services/${ID}`), params({ id: ID })),
  'services/[id]/licenses/[licenseId]': () =>
    license.GET(req(`/api/v1/settings/services/${ID}/licenses/${ID2}`), params({ id: ID, licenseId: ID2 })),
  'services/[id]/licenses/[licenseId]/devices': () =>
    licenseDevices.GET(req(`/api/v1/settings/services/${ID}/licenses/${ID2}/devices`), params({ id: ID, licenseId: ID2 })),
}

/** Reference lists a technician's forms read: staff, no settings:read. */
const STAFF_REFERENCE: Record<string, () => Promise<Response>> = {
  categories: () => categories.GET(req('/api/v1/settings/categories')),
  'asset-types': () => assetTypes.GET(req('/api/v1/settings/asset-types')),
  'checklist-templates': () => checklistTemplates.GET(req('/api/v1/settings/checklist-templates?active=true')),
}

const REPORTS: Record<string, () => Promise<Response>> = {
  'asset-inventory': () => assetInventory.GET(req('/api/v1/reports/asset-inventory')),
  'ticket-summary': () => ticketSummary.GET(req('/api/v1/reports/ticket-summary')),
}

suite('reads and deletes need their grantable permission (database)', () => {
  const people = {} as Record<Who, { account: string; email: string }>
  let articleId = ''

  const as = (who: Who) => { h.viewer = people[who] }

  async function attempt(fn: () => Promise<Response>): Promise<Response> {
    await h.db.query('SAVEPOINT attempt')
    try {
      return await fn()
    } finally {
      await h.db.query('ROLLBACK TO SAVEPOINT attempt')
    }
  }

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
    const email = `${name}@permreads.test`
    const p = await h.db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, 'staff', $2, $3) RETURNING id`,
      [h.orgId, name, email],
    )
    const a = await h.db.query(
      `INSERT INTO accounts (organization_id, person_id, email, name, status) VALUES ($1, $2, $3, $4, 'active') RETURNING id`,
      [h.orgId, p.rows[0].id, email, name],
    )
    const account = a.rows[0].id as string
    if (granter === null) await grantBootstrapOwner(h.db, h.orgId, account)
    else await setAccountRoles(h.db, account, [await roleId(role)], granter)
    h.accounts.set(email, account)
    return { account, email }
  }

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    const org = await h.db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('Permission reads test', now()) RETURNING id`)
    h.orgId = org.rows[0].id
    await syncBuiltInRoles(h.db, h.orgId)

    people.owner = await person('olive', 'owner', null)
    people.technician = await person('tara', 'technician', people.owner.account)
    people.reader = await person('rhea', 'reader', people.owner.account)
    people.member = await person('max', 'member', people.owner.account)
    people.staffNoPerms = await person('sam', await customRole('Service desk', ['tickets:write']), people.owner.account)
    people.settingsViewer = await person('vic', await customRole('Settings viewer', ['settings:read']), people.owner.account)
    people.kbWriter = await person('kim', await customRole('KB writers', ['kb:write']), people.owner.account)

    await h.db.query(`UPDATE accounts SET locked_reason = 'Too many attempts' WHERE id = $1`, [people.reader.account])

    const a = await h.db.query(
      `INSERT INTO kb_articles (organization_id, title, slug, content, visibility, status, author_id)
       VALUES ($1, 'Printer setup', 'printer-setup', '<p>Steps</p>', 'internal', 'draft', $2) RETURNING id`,
      [h.orgId, people.kbWriter.account],
    )
    articleId = a.rows[0].id
  })

  afterAll(async () => {
    if (!h.db) return
    await h.db.query('ROLLBACK')
    await h.db.end()
  })

  describe('the account list needs accounts:read', () => {
    for (const who of ['technician', 'staffNoPerms', 'settingsViewer', 'member'] as const) {
      it(`${who}: GET /accounts → 403`, async () => {
        as(who)
        expect((await attempt(() => accounts.GET(req('/api/v1/accounts')))).status).toBe(403)
      })
    }

    for (const who of ['owner', 'reader'] as const) {
      it(`${who}: GET /accounts → 200 with the account details`, async () => {
        as(who)
        const res = await attempt(() => accounts.GET(req('/api/v1/accounts')))
        expect(res.status).toBe(200)
        const rows = (await res.json()).data as Array<Record<string, unknown>>
        expect(rows.find(r => r.id === people.reader.account)?.locked_reason).toBe('Too many attempts')
      })
    }

    it('staff pick from names only: id, person, name and email', async () => {
      as('technician')
      const res = await attempt(() => accountNames.GET(req('/api/v1/accounts/names')))
      expect(res.status).toBe(200)
      const rows = (await res.json()).data as Array<Record<string, unknown>>
      expect(rows.map(r => r.id)).toContain(people.reader.account)
      for (const row of rows) expect(Object.keys(row).sort()).toEqual(['email', 'id', 'name', 'person_id'])
    })

    it('names: assignable keeps accounts that see more than their own tickets', async () => {
      as('technician')
      const res = await attempt(() => accountNames.GET(req('/api/v1/accounts/names?assignable=true')))
      const ids = ((await res.json()).data as Array<{ id: string }>).map(r => r.id)
      expect(ids).toContain(people.technician.account)
      expect(ids).not.toContain(people.member.account)
    })

    it('names: only active or invited accounts can be asked for', async () => {
      as('technician')
      expect((await attempt(() => accountNames.GET(req('/api/v1/accounts/names?status=suspended')))).status).toBe(400)
      expect((await attempt(() => accountNames.GET(req('/api/v1/accounts/names?status=active,invited')))).status).toBe(200)
    })

    it('names: not for end users', async () => {
      as('member')
      expect((await attempt(() => accountNames.GET(req('/api/v1/accounts/names')))).status).toBe(403)
    })
  })

  describe('deleting a knowledge base article needs kb:delete', () => {
    const del = () => article.DELETE(req(`/api/v1/kb/articles/${articleId}`, 'DELETE'), params({ id: articleId }))

    it('kb:write without kb:delete is refused, even for the author', async () => {
      as('kbWriter')
      expect((await attempt(del)).status).toBe(403)
    })

    it('a technician deletes it', async () => {
      as('technician')
      expect((await attempt(del)).status).toBe(204)
    })
  })

  describe('reports need reports:read', () => {
    for (const [name, call] of Object.entries(REPORTS)) {
      it(`${name}: staff without reports:read → 403`, async () => {
        as('staffNoPerms')
        expect((await attempt(call)).status).toBe(403)
      })
      it(`${name}: reader and technician → 200`, async () => {
        for (const who of ['reader', 'technician'] as const) {
          as(who)
          expect((await attempt(call)).status, who).toBe(200)
        }
      })
    }
  })

  describe('settings reads need settings:read', () => {
    for (const [name, call] of Object.entries(SETTINGS_READS)) {
      it(`${name}: technician and staff without it → 403, settings:read passes`, async () => {
        for (const who of ['technician', 'staffNoPerms'] as const) {
          as(who)
          expect((await attempt(call)).status, who).toBe(403)
        }
        as('settingsViewer')
        expect([401, 403]).not.toContain((await attempt(call)).status)
      })
    }

    for (const [name, call] of Object.entries(STAFF_REFERENCE)) {
      it(`${name}: a technician's form list, staff read it`, async () => {
        as('technician')
        expect((await attempt(call)).status).toBe(200)
        as('member')
        expect((await attempt(call)).status).toBe(403)
      })
    }
  })
})
