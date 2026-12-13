import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

// The article route must apply the same visibility rule as search and lists
// (lib/kb-visibility.ts). The SQL predicate folds the public / authenticated /
// internal tiers to TRUE/FALSE literals for the viewer, so the mock below
// answers the visibility query by reading those literals.

type Visibility = 'public' | 'authenticated' | 'internal' | 'private'

const state: {
  visibility: Visibility
  session: boolean
  role: { permissions: string[]; ticket_access: string } | null
} = { visibility: 'internal', session: true, role: null }

// Stored roles (lib/roles.ts shape): a member sees their own tickets, a technician their team's.
const MEMBER = { permissions: ['kb:read', 'ai:write'], ticket_access: 'own' }
const TECHNICIAN = { permissions: ['tickets:read', 'tickets:write', 'kb:read'], ticket_access: 'team' }

vi.mock('@/lib/db', () => ({
  pool: {
    query: async (sql: string) => {
      if (/AND a\.slug = \$2/.test(sql)) {
        return {
          rows: [{
            id: 'art-1', title: 'T', slug: 'runbook', content: '<p>secret runbook</p>',
            content_format: 'html', category_id: 'cat-1', visibility: state.visibility,
            visible_to_roles: [], visible_to_companies: [], visible_to_locations: [],
            visible_to_departments: [], visible_to_job_titles: [],
            visible_to_employment_types: [],
            author_id: null,
          }],
        }
      }
      if (/SELECT person_id AS contact_id FROM accounts/.test(sql)) return { rows: [{ contact_id: null }] }
      if (/SELECT 1 FROM kb_articles a/.test(sql)) {
        const tier = (t: string) => new RegExp(`'${t}' AND TRUE`).test(sql)
        const ok = state.visibility === 'public' || tier(state.visibility)
        return { rows: ok ? [{ '?column?': 1 }] : [] }
      }
      return { rows: [] }
    },
  },
}))
vi.mock('@/lib/org', () => ({
  getOrgId: async () => 'org-1',
  getUserId: async () => 'user-1',
}))
vi.mock('@/lib/auth', () => ({
  auth: { api: { getSession: async () => (state.session ? { user: { email: 'r@example.test' } } : null) } },
}))
// The viewer's permissions come from their roles (lib/permissions.ts).
vi.mock('@/lib/permissions', () => ({
  hasPermission: async () => false,
  getUserPermissions: async () => ({
    permissions: state.role?.permissions ?? [],
    ticketAccess: state.role?.ticket_access ?? 'own',
    adminAccess: state.role?.permissions.includes('admin:full') ?? false,
  }),
}))

const { GET } = await import('./route')

function get() {
  const req = new NextRequest('http://localhost/api/v1/kb/public/article/runbook')
  return GET(req, { params: Promise.resolve({ slug: 'runbook' }) })
}

beforeEach(() => {
  state.visibility = 'internal'
  state.session = true
  state.role = MEMBER
})

describe('GET /api/v1/kb/public/article/[slug] visibility', () => {
  it('hides an internal article from a signed-in user without a staff role', async () => {
    const res = await get()
    expect(res.status).toBe(404)
  })

  it('shows an internal article to a staff role', async () => {
    state.role = TECHNICIAN
    const res = await get()
    expect(res.status).toBe(200)
  })

  it('hides an internal article from a visitor who is not signed in', async () => {
    state.session = false
    state.role = null
    const res = await get()
    expect(res.status).toBe(404)
  })

  it('shows an authenticated article to any signed-in user', async () => {
    state.visibility = 'authenticated'
    const res = await get()
    expect(res.status).toBe(200)
  })

  it('shows a public article to a visitor', async () => {
    state.visibility = 'public'
    state.session = false
    state.role = null
    const res = await get()
    expect(res.status).toBe(200)
  })
})
