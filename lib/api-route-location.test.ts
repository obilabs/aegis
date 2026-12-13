/**
 * Every API route is under /api/v1 (one versioned surface, so a later /api/v2
 * can be served and tested beside it). The only exception is Better Auth's
 * own handler at /api/auth/*.
 *
 * NOT_YET_MOVED lists the areas still being moved. It only shrinks: each
 * part of the move removes its prefix, an entry with no route left under it
 * fails, and the list is empty when the move is done.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const API = join(ROOT, 'app', 'api')

/** The Better Auth catch-all. Nothing else lives under app/api/auth. */
const BETTER_AUTH = 'auth/[...all]'

/**
 * Areas not yet under /api/v1, one entry per portal area so a part of the
 * move can take some and leave the rest. Remove an entry in the change that
 * moves it.
 */
const NOT_YET_MOVED = [
  'portal/activity',
  'portal/admin',
  'portal/ai-disclaimer',
  'portal/applications',
  'portal/asset-groups',
  'portal/assets',
  'portal/banners',
  'portal/catalog',
  'portal/categories',
  'portal/certificates',
  'portal/companies',
  'portal/contacts',
  'portal/credentials',
  'portal/dashboard',
  'portal/delegations',
  'portal/departments',
  'portal/documents',
  'portal/domains',
  'portal/employment-types',
  'portal/groups',
  'portal/items',
  'portal/job-titles',
  'portal/kb',
  'portal/license-costs',
  'portal/locations',
  'portal/me',
  'portal/media',
  'portal/networks',
  'portal/notes',
  'portal/notifications',
  'portal/operations',
  'portal/people',
  'portal/permissions',
  'portal/policies',
  'portal/providers',
  'portal/reports',
  'portal/requests',
  'portal/search',
  'portal/settings',
  'portal/telemetry-consent-banner',
  'portal/users',
  'settings',
]

function routeDirs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) routeDirs(full, out)
    else if (name === 'route.ts') out.push(relative(API, dir).split(sep).join('/'))
  }
  return out
}

const routes = routeDirs(API)

function outside(all: string[], waiting: string[]): string[] {
  return all.filter(r =>
    !r.startsWith('v1/') && r !== BETTER_AUTH && !waiting.some(p => r === p || r.startsWith(p + '/')),
  )
}

describe('API route location', () => {
  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThan(150)
    expect(routes).toContain(BETTER_AUTH)
  })

  it('every route is under app/api/v1, except Better Auth and the areas still moving', () => {
    expect(outside(routes, NOT_YET_MOVED)).toEqual([])
  })

  it('every area still listed has routes left to move', () => {
    const stale = NOT_YET_MOVED.filter(p => !routes.some(r => r === p || r.startsWith(p + '/')))
    expect(stale, 'remove the entry: that area has moved').toEqual([])
  })

  it('flags a route outside /api/v1 (control)', () => {
    expect(outside(['v1/features', 'auth/[...all]', 'auth/set-password', 'health', 'portal/x'], ['portal']))
      .toEqual(['auth/set-password', 'health'])
  })
})
