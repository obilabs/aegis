/**
 * Group members are removed in one place each, so every removal is audited:
 * aegis_remove_group_member() for people, aegis_remove_asset_group_member()
 * for assets (database/init.sql). Core's erase_person also deletes the
 * memberships of an erased person and records the erasure itself.
 *
 * Fails if any other SQL in the repo, or any TypeScript, deletes members, or
 * if a table from before the move to core groups comes back.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '..')

function files(dir: string, ext: RegExp, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) files(p, ext, out)
    else if (ext.test(name)) out.push(p)
  }
  return out
}

/** The bodies of the functions in init.sql, by name. */
function sqlFunctions(src: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of src.matchAll(/CREATE FUNCTION public\.(\w+)\([\s\S]*?AS \$(\w*)\$([\s\S]*?)\$\2\$;/g)) {
    out.set(m[1], m[3])
  }
  return out
}

const DELETE_MEMBERS = /DELETE\s+FROM\s+(public\.)?(group_members|aegis_asset_group_members)\b/i

describe('group member removal', () => {
  const init = readFileSync(join(ROOT, 'database', 'init.sql'), 'utf8')

  it('only the audited functions delete members in init.sql', () => {
    const deleting = [...sqlFunctions(init)].filter(([, body]) => DELETE_MEMBERS.test(body)).map(([name]) => name).sort()
    expect(deleting).toEqual(['aegis_remove_asset_group_member', 'aegis_remove_group_member'])
    // Outside any function body, nothing deletes members either.
    const outside = init.replace(/CREATE FUNCTION[\s\S]*?AS \$(\w*)\$[\s\S]*?\$\1\$;/g, '')
    expect(DELETE_MEMBERS.test(outside)).toBe(false)
  })

  it('no TypeScript or other SQL deletes members', () => {
    const hits = [
      ...files(join(ROOT, 'app'), /\.(ts|tsx)$/),
      ...files(join(ROOT, 'lib'), /\.(ts|tsx)$/),
      ...files(join(ROOT, 'scripts'), /\.(ts|mjs|js|sql)$/),
      ...files(join(ROOT, 'database', 'migrations'), /\.sql$/),
    ]
      .filter(f => !/\.test\.tsx?$/.test(f))
      .filter(f => DELETE_MEMBERS.test(readFileSync(f, 'utf8')))
      .map(f => relative(ROOT, f))
    expect(hits).toEqual([])
  })

  it('the tables from before the move to core groups are gone', () => {
    expect(init).not.toMatch(/\bdynamic_group(s|_members|_rules)\b/)
    expect(init).not.toMatch(/\bevaluate_dynamic_group\b/)
  })
})
