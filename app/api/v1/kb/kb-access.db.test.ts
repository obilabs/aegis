/**
 * Who sees what through the knowledge base and documents routes under
 * /api/v1, against a real database built the way a fresh install builds it.
 * Runs only when AEGIS_TEST_DATABASE_URL is set (the CI database job);
 * everything happens in one transaction that is rolled back.
 *
 * KB visibility comes only from lib/kb-visibility.ts and its database twin
 * search_kb_articles_for_user(): public / authenticated / internal / private
 * (audiences, including the built-in All staff group). The route handlers
 * are called as they are, with the database client swapped for the test's
 * transaction and the session for the viewer under test.
 *
 *   - Signed out: nothing but public articles and their images.
 *   - A guest (an external contact with the member role) and a member (a
 *     staff person with the member role) never get an internal article, or a
 *     private one whose audience they are not in, through the KB home, search,
 *     a category page, the article, its related articles, the vote, the
 *     editor routes or an image. A member is in All staff, so an article for
 *     All staff reaches them and not the guest.
 *   - A technician (staff role) gets internal articles too.
 *   - Policy acknowledgement and training completion record what they did
 *     before; the policy list stays staff only. A policy or training the
 *     caller cannot read is not found on its own routes either: no
 *     acknowledgement, no attempt, and never the answers.
 *   - A document in a restricted folder (and its attachments) is not found
 *     for a role without a grant.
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
  // A route's own transaction becomes a savepoint inside the test's one.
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
  return { ...actual, downloadFile: async () => ({ body: 'file', contentType: 'image/png', contentLength: 4 }) }
})
vi.mock('@/lib/audit', () => ({ logAudit: () => {}, getClientIp: () => '127.0.0.1' }))

import { grantBootstrapOwner, setAccountRoles, syncBuiltInRoles } from '@/lib/role-store'
import { parseAssessmentDSL } from '@/lib/assessment-parser'
import * as kbHome from './route'
import * as kbSearch from './search/route'
import * as kbArticles from './articles/route'
import * as kbArticle from './articles/[id]/route'
import * as kbFeedback from './[slug]/feedback/route'
import * as ackStatus from './[slug]/acknowledgment-status/route'
import * as acknowledge from './[slug]/acknowledge/route'
import * as completeTraining from './[slug]/complete-training/route'
import * as trainingStatus from './[slug]/training-status/route'
import * as publicArticle from './public/article/[slug]/route'
import * as kbImage from './images/[id]/route'
import * as policies from '../policies/route'
import * as documents from '../documents/route'
import * as policyOne from '../policies/[id]/route'
import * as documentOne from '../documents/[id]/route'
import * as attachments from '../documents/[id]/attachments/route'
import * as attachmentOne from '../documents/[id]/attachments/[attachmentId]/route'

const url = process.env.AEGIS_TEST_DATABASE_URL
const suite = url ? describe : describe.skip

type Viewer = 'anonymous' | 'guest' | 'member' | 'technician'
const ARTICLES = ['public', 'authenticated', 'internal', 'private-all-staff', 'private-technicians'] as const
type Slug = (typeof ARTICLES)[number]

const SEES: Record<Viewer, Slug[]> = {
  anonymous: ['public'],
  guest: ['public', 'authenticated'],
  member: ['public', 'authenticated', 'private-all-staff'],
  technician: ['public', 'authenticated', 'internal', 'private-all-staff', 'private-technicians'],
}

suite('KB and documents under /api/v1: who sees what (database)', () => {
  const people: Record<Exclude<Viewer, 'anonymous'>, { account: string; email: string }> = {} as never
  const articleIds: Record<string, string> = {}
  const imageIds: Record<string, string> = {}
  let docId = ''
  let attachmentId = ''

  const as = (v: Viewer) => { h.viewer = v === 'anonymous' ? null : people[v] }
  const req = (path: string, init?: { method?: string; json?: unknown }) =>
    new NextRequest('https://aegis.example' + path, {
      method: init?.method ?? 'GET',
      headers: { 'content-type': 'application/json', 'user-agent': 'vitest' },
      body: init?.json === undefined ? undefined : JSON.stringify(init.json),
    })
  const params = <T,>(p: T) => ({ params: Promise.resolve(p) })
  async function body(res: Response) {
    return res.json() as Promise<{ data?: any; next_cursor?: string | null; error?: { code: string } }>
  }
  const slugsOf = (rows: { slug: string }[]) => rows.map(r => r.slug).filter(s => (ARTICLES as readonly string[]).includes(s)).sort()

  async function person(name: string, type: 'staff' | 'contact', role: string, owner: string | null) {
    const email = `${name}@kbaccess.test`
    const p = await h.db.query(
      `INSERT INTO people (organization_id, person_type, first_name, email) VALUES ($1, $2, $3, $4) RETURNING id`,
      [h.orgId, type, name, email],
    )
    const a = await h.db.query(
      `INSERT INTO accounts (organization_id, person_id, email, status) VALUES ($1, $2, $3, 'active') RETURNING id`,
      [h.orgId, p.rows[0].id, email],
    )
    const account = a.rows[0].id as string
    if (owner === null) await grantBootstrapOwner(h.db, h.orgId, account)
    else await setAccountRoles(h.db, account, [await roleId(role)], owner)
    h.accounts.set(email, account)
    return { account, email }
  }

  async function roleId(name: string): Promise<string> {
    const r = await h.db.query(`SELECT id FROM roles WHERE organization_id = $1 AND name = $2`, [h.orgId, name])
    return r.rows[0].id
  }

  beforeAll(async () => {
    h.db = new pg.Client({ connectionString: url })
    await h.db.connect()
    await h.db.query('BEGIN')
    // The routes read the organization from getOrgId(); a fresh test org has no rows of its own yet.
    const org = await h.db.query(`INSERT INTO organizations (name, setup_completed_at) VALUES ('KB access test', now()) RETURNING id`)
    h.orgId = org.rows[0].id
    await syncBuiltInRoles(h.db, h.orgId)
    const allStaff = (await h.db.query(`SELECT aegis_ensure_builtin_groups($1) AS id`, [h.orgId])).rows[0].id

    const owner = await person('olive', 'staff', 'owner', null)
    people.technician = await person('tara', 'staff', 'technician', owner.account)
    people.member = await person('mona', 'staff', 'member', owner.account)
    people.guest = await person('gus', 'contact', 'member', owner.account)

    const cat = await h.db.query(
      `INSERT INTO kb_categories (organization_id, name, slug) VALUES ($1, 'Zebra things', 'zebra-things') RETURNING id`,
      [h.orgId],
    )
    const technicianRole = await roleId('technician')
    for (const slug of ARTICLES) {
      const img = await h.db.query(
        `INSERT INTO kb_images (organization_id, storage_key, file_name, content_type, size_bytes)
         VALUES ($1, $2, 'a.png', 'image/png', 4) RETURNING id`,
        [h.orgId, `kb/${slug}.png`],
      )
      imageIds[slug] = img.rows[0].id
      const visibility = slug.startsWith('private') ? 'private' : slug
      const a = await h.db.query(
        `INSERT INTO kb_articles (organization_id, title, slug, summary, content, content_plain, category_id,
                                  visibility, status, published_at, visible_to_roles, visible_to_groups, author_id)
         VALUES ($1, $2, $3, 'zebra', $4, $5, $6, $7, 'published', now(), $8, $9, $10) RETURNING id`,
        [
          h.orgId, `Zebra ${slug}`, slug,
          `<p>zebra ${slug}</p><img src="/api/v1/kb/images/${img.rows[0].id}">`, `zebra ${slug}`, cat.rows[0].id,
          visibility,
          slug === 'private-technicians' ? [technicianRole] : [],
          slug === 'private-all-staff' ? [allStaff] : [],
          owner.account,
        ],
      )
      articleIds[slug] = a.rows[0].id
    }

    // A policy every staff person must acknowledge, and a published training.
    await h.db.query(
      `INSERT INTO kb_articles (organization_id, title, slug, content, category_id, visibility, status, published_at,
                                article_type, requires_acknowledgment, required_for_audience_kind)
       VALUES ($1, 'Zebra policy', 'zebra-policy', '<p>sign</p>', $2, 'authenticated', 'published', now(),
               'policy', true, 'internal')`,
      [h.orgId, cat.rows[0].id],
    )
    const quiz = parseAssessmentDSL(
      ['---', 'type: SINGLE_CHOICE', 'difficulty: EASY', 'explanation: |', '  Because.', '---',
        '# Question', 'Which one?', '', '## Choices', 'A. This *[CORRECT]*', 'B. That'].join('\n'),
      80,
    )
    expect(quiz.success, JSON.stringify(quiz.errors)).toBe(true)
    await h.db.query(
      `INSERT INTO kb_articles (organization_id, title, slug, content, category_id, visibility, status, published_at,
                                article_type, assessment, passing_score)
       VALUES ($1, 'Zebra training', 'zebra-training', '<p>learn</p>', $2, 'authenticated', 'published', now(),
               'training', $3, 80)`,
      [h.orgId, cat.rows[0].id, JSON.stringify(quiz.data)],
    )

    // The same, but internal: staff only. In a category of their own so the
    // counts above stay as they are.
    const staffCat = await h.db.query(
      `INSERT INTO kb_categories (organization_id, name, slug) VALUES ($1, 'Yak things', 'yak-things') RETURNING id`,
      [h.orgId],
    )
    const ip = await h.db.query(
      `INSERT INTO kb_articles (organization_id, title, slug, content, category_id, visibility, status, published_at,
                                article_type, requires_acknowledgment, required_for_audience_kind)
       VALUES ($1, 'Yak policy', 'yak-policy', '<p>sign</p>', $2, 'internal', 'published', now(),
               'policy', true, 'internal') RETURNING id`,
      [h.orgId, staffCat.rows[0].id],
    )
    articleIds['yak-policy'] = ip.rows[0].id
    const training = await h.db.query(
      `INSERT INTO kb_articles (organization_id, title, slug, content, category_id, visibility, status, published_at,
                                article_type, assessment, passing_score)
       VALUES ($1, 'Yak training', 'yak-training', '<p>learn</p>', $2, 'internal', 'published', now(),
               'training', $3, 80) RETURNING id`,
      [h.orgId, staffCat.rows[0].id, JSON.stringify(quiz.data)],
    )
    articleIds['yak-training'] = training.rows[0].id

    // A restricted folder only technicians may open, with a document and an attachment.
    const folder = await h.db.query(
      `INSERT INTO folders (organization_id, name, is_restricted) VALUES ($1, 'Zebra vault', true) RETURNING id`,
      [h.orgId],
    )
    await h.db.query(
      `INSERT INTO folder_permissions (organization_id, folder_id, role, permission) VALUES ($1, $2, 'technician', 'read')`,
      [h.orgId, folder.rows[0].id],
    )
    const doc = await h.db.query(
      `INSERT INTO documents (organization_id, title, folder_id) VALUES ($1, 'Zebra runbook', $2) RETURNING id`,
      [h.orgId, folder.rows[0].id],
    )
    docId = doc.rows[0].id
    const att = await h.db.query(
      `INSERT INTO document_attachments (organization_id, document_id, file_name, storage_key)
       VALUES ($1, $2, 'runbook.pdf', 'documents/runbook.pdf') RETURNING id`,
      [h.orgId, docId],
    )
    attachmentId = att.rows[0].id
  })

  afterAll(async () => {
    if (!h.db) return
    await h.db.query('ROLLBACK').catch(() => {})
    await h.db.end()
  })

  describe.each(['guest', 'member', 'technician'] as const)('signed in as a %s', (who) => {
    it('the KB home lists and counts only the articles they may read', async () => {
      as(who)
      const res = await kbHome.GET(req('/api/v1/kb'))
      expect(res.status).toBe(200)
      const { data } = await body(res)
      const seen = slugsOf([...data.featuredArticles, ...data.recentArticles])
      expect([...new Set(seen)]).toEqual([...SEES[who]].sort())
      const card = data.categories.find((c: { slug: string }) => c.slug === 'zebra-things')
      // The two policy and training articles are 'authenticated': every signed-in viewer counts them.
      expect(card.article_count).toBe(SEES[who].length + 2)
    })

    it('search and the category page return only those articles', async () => {
      as(who)
      const found = await body(await kbSearch.GET(req('/api/v1/kb/search?q=zebra&limit=50')))
      expect(slugsOf(found.data.articles)).toEqual([...SEES[who]].sort())
      const page = await body(await kbSearch.GET(req('/api/v1/kb/search?category=zebra-things')))
      expect(slugsOf(page.data.articles)).toEqual([...SEES[who]].sort())
    })

    it('an article, its related articles and its vote are found only when they may read it', async () => {
      as(who)
      for (const slug of ARTICLES) {
        const res = await publicArticle.GET(req(`/api/v1/kb/public/article/${slug}`), params({ slug }))
        const vote = await kbFeedback.GET(req(`/api/v1/kb/${slug}/feedback`), params({ slug }))
        if (SEES[who].includes(slug)) {
          expect(res.status, slug).toBe(200)
          const { data } = await body(res)
          expect(slugsOf(data.relatedArticles).every(s => SEES[who].includes(s as Slug)), slug).toBe(true)
          expect(vote.status, slug).toBe(200)
        } else {
          expect(res.status, slug).toBe(404)
          expect(vote.status, slug).toBe(404)
        }
      }
    })

    it('an image is served only with an article they may read', async () => {
      as(who)
      for (const slug of ARTICLES) {
        const res = await kbImage.GET(req(`/api/v1/kb/images/${imageIds[slug]}`), params({ id: imageIds[slug] }))
        expect(res.status, slug).toBe(SEES[who].includes(slug) ? 200 : 404)
      }
    })
  })

  describe('signed out', () => {
    it('the signed-in KB routes refuse, and only the public article and its image are served', async () => {
      as('anonymous')
      expect((await kbHome.GET(req('/api/v1/kb'))).status).toBe(401)
      expect((await kbSearch.GET(req('/api/v1/kb/search?q=zebra'))).status).toBe(401)
      for (const slug of ARTICLES) {
        const res = await publicArticle.GET(req(`/api/v1/kb/public/article/${slug}`), params({ slug }))
        expect(res.status, slug).toBe(SEES.anonymous.includes(slug) ? 200 : 404)
        const img = await kbImage.GET(req(`/api/v1/kb/images/${imageIds[slug]}`), params({ id: imageIds[slug] }))
        expect(img.status, slug).toBe(SEES.anonymous.includes(slug) ? 200 : 404)
      }
    })
  })

  describe('the editor routes', () => {
    it('refuse a guest and a member, and give a technician the raw article', async () => {
      for (const who of ['guest', 'member'] as const) {
        as(who)
        expect((await kbArticles.GET(req('/api/v1/kb/articles'))).status).toBe(403)
        for (const slug of ARTICLES) {
          const res = await kbArticle.GET(req(`/api/v1/kb/articles/${articleIds[slug]}`), params({ id: articleIds[slug] }))
          expect(res.status, `${who} ${slug}`).toBe(404)
        }
      }
      as('technician')
      const list = await body(await kbArticles.GET(req('/api/v1/kb/articles?limit=500')))
      expect(slugsOf(list.data)).toEqual([...ARTICLES].sort())
      expect(list.next_cursor).toBeNull()
      const one = await kbArticle.GET(req(`/api/v1/kb/articles/${articleIds.internal}`), params({ id: articleIds.internal }))
      expect(one.status).toBe(200)
      expect((await body(one)).data.article.slug).toBe('internal')
    })
  })

  describe('policy acknowledgement and training', () => {
    it('a staff member owes the policy and acknowledges it once; a guest owes nothing', async () => {
      as('guest')
      const guest = await body(await ackStatus.GET(req('/api/v1/kb/zebra-policy/acknowledgment-status'), params({ slug: 'zebra-policy' })))
      expect(guest.data).toEqual({ requires_acknowledgment: false, acknowledged: false, valid: false })

      as('member')
      const before = await body(await ackStatus.GET(req('/api/v1/kb/zebra-policy/acknowledgment-status'), params({ slug: 'zebra-policy' })))
      expect(before.data).toMatchObject({ requires_acknowledgment: true, acknowledged: false, valid: false })
      const first = await acknowledge.POST(req('/api/v1/kb/zebra-policy/acknowledge', { method: 'POST' }), params({ slug: 'zebra-policy' }))
      expect((await body(first)).data).toEqual({ acknowledged: true, already: false })
      const again = await acknowledge.POST(req('/api/v1/kb/zebra-policy/acknowledge', { method: 'POST' }), params({ slug: 'zebra-policy' }))
      expect((await body(again)).data).toEqual({ acknowledged: true, already: true })
      const after = await body(await ackStatus.GET(req('/api/v1/kb/zebra-policy/acknowledgment-status'), params({ slug: 'zebra-policy' })))
      expect(after.data).toMatchObject({ requires_acknowledgment: true, acknowledged: true, valid: true, needs_reack: false })
    })

    it('the policy list is for staff, and counts the acknowledgement', async () => {
      as('member')
      expect((await policies.GET(req('/api/v1/policies'))).status).toBe(403)
      as('technician')
      const res = await body(await policies.GET(req('/api/v1/policies')))
      const policy = res.data.find((p: { slug: string }) => p.slug === 'zebra-policy')
      expect(policy).toMatchObject({ requiresAcknowledgment: true, acknowledged: 1 })
      expect(res.next_cursor).toBeNull()
    })

    it('a training attempt is scored and recorded for the person who took it', async () => {
      as('member')
      const done = await completeTraining.POST(
        req('/api/v1/kb/zebra-training/complete-training', { method: 'POST', json: { answers: { 0: ['A'] }, time_spent_seconds: 5 } }),
        params({ slug: 'zebra-training' }),
      )
      expect(done.status).toBe(200)
      expect((await body(done)).data).toMatchObject({ score: 100, passed: true, attempt_number: 1 })
      const status = await body(await trainingStatus.GET(req('/api/v1/kb/zebra-training/training-status'), params({ slug: 'zebra-training' })))
      expect(status.data).toMatchObject({ is_training: true, attempts: 1, best_passed: true })
      as('technician')
      const other = await body(await trainingStatus.GET(req('/api/v1/kb/zebra-training/training-status'), params({ slug: 'zebra-training' })))
      expect(other.data).toMatchObject({ attempts: 0, best_passed: false })
    })
  })

  describe('a policy or training the caller cannot read', () => {
    for (const who of ['guest', 'member'] as const) {
      it(`is not found for a ${who}, and nothing is recorded or answered`, async () => {
        as(who)
        const done = await completeTraining.POST(
          req('/api/v1/kb/yak-training/complete-training', { method: 'POST', json: { answers: { 0: ['B'] } } }),
          params({ slug: 'yak-training' }),
        )
        expect(done.status).toBe(404)
        expect(JSON.stringify(await body(done))).not.toMatch(/correctAnswers|results/)
        expect((await trainingStatus.GET(req('/api/v1/kb/yak-training/training-status'), params({ slug: 'yak-training' }))).status).toBe(404)

        expect((await ackStatus.GET(req('/api/v1/kb/yak-policy/acknowledgment-status'), params({ slug: 'yak-policy' }))).status).toBe(404)
        expect((await acknowledge.POST(req('/api/v1/kb/yak-policy/acknowledge', { method: 'POST' }), params({ slug: 'yak-policy' }))).status).toBe(404)
        const id = articleIds['yak-policy']
        expect((await policyOne.POST(req(`/api/v1/policies/${id}`, { method: 'POST' }), params({ id }))).status).toBe(404)

        const recorded = await h.db.query(
          `SELECT (SELECT count(*) FROM training_completions WHERE article_id = $1)::int AS attempts,
                  (SELECT count(*) FROM kb_article_acknowledgments WHERE article_id = $2)::int AS acks`,
          [articleIds['yak-training'], id],
        )
        expect(recorded.rows[0]).toEqual({ attempts: 0, acks: 0 })
      })
    }

    it('works as before for a technician, who may read it', async () => {
      as('technician')
      const done = await completeTraining.POST(
        req('/api/v1/kb/yak-training/complete-training', { method: 'POST', json: { answers: { 0: ['A'] } } }),
        params({ slug: 'yak-training' }),
      )
      expect(done.status).toBe(200)
      expect((await body(done)).data).toMatchObject({ score: 100, passed: true, attempt_number: 1 })
      const status = await body(await trainingStatus.GET(req('/api/v1/kb/yak-training/training-status'), params({ slug: 'yak-training' })))
      expect(status.data).toMatchObject({ is_training: true, attempts: 1 })
      const owed = await body(await ackStatus.GET(req('/api/v1/kb/yak-policy/acknowledgment-status'), params({ slug: 'yak-policy' })))
      expect(owed.data).toMatchObject({ requires_acknowledgment: true, acknowledged: false })
      const id = articleIds['yak-policy']
      const one = await body(await policyOne.GET(req(`/api/v1/policies/${id}`), params({ id })))
      expect(one.data.policy).toMatchObject({ id, userAcknowledged: false })
      expect((await acknowledge.POST(req('/api/v1/kb/yak-policy/acknowledge', { method: 'POST' }), params({ slug: 'yak-policy' }))).status).toBe(200)
    })
  })

  describe('documents in a restricted folder', () => {
    it('are not found for a role without a grant, attachments included', async () => {
      as('member')
      const list = await body(await documents.GET(req('/api/v1/documents')))
      expect(list.data.documents.map((d: { id: string }) => d.id)).not.toContain(docId)
      expect(list.data.folders.map((f: { name: string }) => f.name)).not.toContain('Zebra vault')
      expect((await documentOne.GET(req(`/api/v1/documents/${docId}`), params({ id: docId }))).status).toBe(404)
      expect((await attachments.GET(req(`/api/v1/documents/${docId}/attachments`), params({ id: docId }))).status).toBe(404)
      const file = await attachmentOne.GET(req(`/api/v1/documents/${docId}/attachments/${attachmentId}`), params({ id: docId, attachmentId }))
      expect(file.status).toBe(404)
    })

    it('are there for a role with the grant', async () => {
      as('technician')
      const list = await body(await documents.GET(req('/api/v1/documents')))
      expect(list.data.documents.map((d: { id: string }) => d.id)).toContain(docId)
      expect((await documentOne.GET(req(`/api/v1/documents/${docId}`), params({ id: docId }))).status).toBe(200)
      const files = await body(await attachments.GET(req(`/api/v1/documents/${docId}/attachments`), params({ id: docId })))
      expect(files.data.map((a: { id: string }) => a.id)).toEqual([attachmentId])
      const file = await attachmentOne.GET(req(`/api/v1/documents/${docId}/attachments/${attachmentId}`), params({ id: docId, attachmentId }))
      expect(file.status).toBe(200)
    })
  })
})
