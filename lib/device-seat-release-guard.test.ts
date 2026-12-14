/**
 * Guard: every path that retires or deletes an asset gives back its device
 * licenses.
 *
 * A device seat is a device_license link from an asset to a license
 * (migration 113). When an asset is soft-deleted (assets.deleted_at IS NOT NULL) or
 * given a status that means it is out of use (RETIRED_ASSET_STATUSES in
 * lib/asset-schema.ts), its device seats are released by
 * releaseDeviceSeatsOfAssets() in lib/services.ts, in the same transaction, so
 * free-seat counts stay true. A hard delete (the retention purge) needs no
 * call: the database removes a deleted item's links (migration 107). This
 * test finds every file that makes one of those writes and fails when it does
 * not call it. Same pattern as lib/seat-release-guard.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { RETIRED_ASSET_STATUSES } from '@/lib/asset-schema'

const ROOT = join(__dirname, '..')
const SCAN_DIRS = ['app', 'lib', 'mcp', 'scripts']
const RELEASE_CALL = /releaseDeviceSeatsOfAssets\s*\(/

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

/** The SET clauses of every `UPDATE assets SET ... WHERE` in the source. */
function setClauses(src: string): string[] {
  const re = /UPDATE\s+(?:public\.)?assets\s+SET\s+([\s\S]*?)\bWHERE\b/gi
  return [...src.matchAll(re)].map(m => m[1])
}

/** Why this file takes an asset out of use, or null when it does not. */
function retires(src: string): string | null {
  const sets = setClauses(src)
  // Soft delete: deleted_at set to anything but NULL (NULL is a restore).
  if (sets.some(set => /\bdeleted_at\s*=\s*(?!NULL\b)\S/i.test(set))) return 'soft-deletes an asset'
  const retired = RETIRED_ASSET_STATUSES.join('|')
  if (sets.some(set => new RegExp(`\\bstatus\\s*=\\s*'(${retired})'`, 'i').test(set))) return 'retires an asset (status)'
  if (sets.some(set => /\bstatus\s*=\s*\$\d+/i.test(set))) return 'sets an asset status from a parameter'
  // A dynamic UPDATE assets SET ${...} whose input carries a status.
  if (sets.some(set => set.includes('${')) && /\bstatus\b/.test(src)) return 'sets an asset status from the request'
  return null
}

function sources(): { rel: string; src: string }[] {
  const files: string[] = []
  for (const d of SCAN_DIRS) walk(join(ROOT, d), files)
  return files.map(f => ({ rel: relative(ROOT, f).split(sep).join('/'), src: readFileSync(f, 'utf8') }))
}

describe('device licenses are given back when an asset is retired or deleted', () => {
  const found = sources()
    .map(({ rel, src }) => ({ rel, why: retires(src), releases: RELEASE_CALL.test(src) }))
    .filter(f => f.why !== null)

  it('finds the known retire and delete path (the scan itself works)', () => {
    expect(found.map(f => f.rel)).toContain('app/api/v1/assets/[id]/route.ts')
  })

  it('every path that retires or soft-deletes an asset calls releaseDeviceSeatsOfAssets', () => {
    const offenders = found.filter(f => !f.releases).map(f => `${f.rel}: ${f.why}`)
    expect(offenders, 'call releaseDeviceSeatsOfAssets() from lib/services.ts in the same transaction').toEqual([])
  })

  it('does not count a restore or a filter as retiring', () => {
    expect(retires("UPDATE assets SET deleted_at = NULL, restored_at = NOW() WHERE id = $1")).toBeNull()
    expect(retires("UPDATE assets SET status = 'active' WHERE id = $1")).toBeNull()
    expect(retires("SELECT * FROM assets WHERE deleted_at IS NOT NULL")).toBeNull()
    expect(retires("UPDATE assets SET deleted_at = NOW() WHERE id = $1")).not.toBeNull()
    expect(retires("UPDATE assets SET deleted_at = $2, deleted_by = $3 WHERE id = $1")).not.toBeNull()
    expect(retires("UPDATE assets SET status = 'disposed' WHERE id = $1")).not.toBeNull()
    expect(retires("UPDATE public.assets SET status = 'retired', updated_at = now() WHERE id = $1")).not.toBeNull()
  })
})
