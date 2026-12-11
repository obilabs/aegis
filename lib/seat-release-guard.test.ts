/**
 * Guard: every path that takes a person away gives back their seats.
 *
 * A seat is a license_holder link (migration 111). When a contact is
 * soft-deleted (contacts.is_deleted = true) or a user account is disabled
 * (users.disabled_at, or a status other than active), the seats they hold are
 * released by releaseSeatsAtOffboarding() in lib/services.ts, in the same
 * transaction, so free-seat counts stay true. This test finds every file that
 * makes one of those writes and fails when it does not call it.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

const ROOT = join(__dirname, '..')
const SCAN_DIRS = ['app', 'lib', 'mcp', 'scripts']
const RELEASE_CALL = /releaseSeatsAtOffboarding\s*\(/

function walk(dir: string, out: string[]): void {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }
  for (const name of entries) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(tsx?|mjs|js)$/.test(name) && !/\.test\.(tsx?|mjs|js)$/.test(name)) out.push(full)
  }
}

/** The SET clauses of every `UPDATE <table> SET ... WHERE` in the source. */
function setClauses(src: string, table: string): string[] {
  const re = new RegExp(`UPDATE\\s+(?:public\\.)?${table}\\s+SET\\s+([\\s\\S]*?)\\bWHERE\\b`, 'gi')
  return [...src.matchAll(re)].map(m => m[1])
}

/** Why this file takes a person away, or null when it does not. */
function deactivates(src: string): string | null {
  if (setClauses(src, 'contacts').some(set => /\bis_deleted\s*=\s*(true|\$\d+)/i.test(set))) {
    return 'soft-deletes a contact'
  }
  const userSets = setClauses(src, 'users')
  if (userSets.some(set => /\bdisabled_at\s*=(?!\s*NULL\b)/i.test(set))) return 'disables a user (disabled_at)'
  if (userSets.some(set => /\bstatus\s*=\s*'(inactive|suspended|disabled)'/i.test(set))) return 'disables a user (status)'
  // A dynamic UPDATE users SET ${...} whose input may carry a non-active status.
  if (userSets.some(set => set.includes('${')) && /status\s*:\s*z\.enum\(\[[^\]]*'(inactive|suspended|disabled)'/.test(src)) {
    return 'disables a user (status from the request)'
  }
  return null
}

function sources(): { rel: string; src: string }[] {
  const files: string[] = []
  for (const d of SCAN_DIRS) walk(join(ROOT, d), files)
  return files.map(f => ({ rel: relative(ROOT, f).split(sep).join('/'), src: readFileSync(f, 'utf8') }))
}

describe('seats are given back at offboarding', () => {
  const found = sources()
    .map(({ rel, src }) => ({ rel, why: deactivates(src), releases: RELEASE_CALL.test(src) }))
    .filter(f => f.why !== null)

  it('finds the known deactivation paths (the scan itself works)', () => {
    const paths = found.map(f => f.rel)
    expect(paths).toContain('app/api/portal/contacts/[id]/route.ts')
    expect(paths).toContain('app/api/portal/users/[id]/route.ts')
    expect(paths).toContain('lib/cascade-revoke.ts')
  })

  it('every path that soft-deletes a contact or disables a user calls releaseSeatsAtOffboarding', () => {
    const offenders = found.filter(f => !f.releases).map(f => `${f.rel}: ${f.why}`)
    expect(offenders, 'call releaseSeatsAtOffboarding() from lib/services.ts in the same transaction').toEqual([])
  })

  it('does not count a restore or a filter as a deactivation', () => {
    expect(deactivates("UPDATE contacts SET is_deleted = false, deleted_at = NULL WHERE id = $1 AND is_deleted = true")).toBeNull()
    expect(deactivates("UPDATE users SET disabled_at = NULL, status = 'active' WHERE id = $1")).toBeNull()
    expect(deactivates("SELECT * FROM contacts WHERE is_deleted = true")).toBeNull()
    expect(deactivates("UPDATE contacts SET is_deleted = true, deleted_at = NOW() WHERE id = $1")).not.toBeNull()
    expect(deactivates("UPDATE users SET status = 'disabled', disabled_at = NOW() WHERE id = $1")).not.toBeNull()
  })
})
