/**
 * Every API route is under /api/v1 (one versioned surface, so a later /api/v2
 * can be served and tested beside it). The only exception is Better Auth's
 * own handler at /api/auth/*.
 * No old-path aliases: a moved route leaves nothing behind.
 */
import { readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')
const API = join(ROOT, 'app', 'api')

/** The Better Auth catch-all. Nothing else lives under app/api/auth. */
const BETTER_AUTH = 'auth/[...all]'


function routeDirs(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) routeDirs(full, out)
    else if (name === 'route.ts') out.push(relative(API, dir).split(sep).join('/'))
  }
  return out
}

const routes = routeDirs(API)

function outside(all: string[]): string[] {
  return all.filter(r => !r.startsWith('v1/') && r !== BETTER_AUTH)
}

describe('API route location', () => {
  it('finds the routes', () => {
    expect(routes.length).toBeGreaterThan(150)
    expect(routes).toContain(BETTER_AUTH)
  })

  it('every route is under app/api/v1, except Better Auth', () => {
    expect(outside(routes)).toEqual([])
  })

  it('flags a route outside /api/v1 (control)', () => {
    expect(outside(['v1/features', 'auth/[...all]', 'auth/set-password', 'health', 'portal/x']))
      .toEqual(['auth/set-password', 'health', 'portal/x'])
  })
})
