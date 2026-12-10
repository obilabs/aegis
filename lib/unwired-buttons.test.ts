/**
 * A button that does nothing when pressed looks finished and is not: the
 * credential vault shipped with Add, Rotate and Edit buttons wired to nothing.
 *
 * This scans every portal page and component for <button>/<Button> elements
 * with no onClick, no submit type, no form, no spread props and no wrapping
 * <Link>. Pages still waiting to be wired are listed in KNOWN with how many
 * such buttons they have. The list may only shrink:
 *  - a new unwired button anywhere fails;
 *  - wiring a listed one fails until its count here is lowered, so the list
 *    never claims a page is unfinished after it was fixed.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '..')

const KNOWN: Record<string, number> = {
  'app/portal/activity/page.tsx': 1, // Export Log
  'app/portal/providers/page.tsx': 2, // Add Provider, Revoke Access
  'app/portal/settings/statuses/page.tsx': 2, // Edit, Delete
  'app/portal/settings/ai/page.tsx': 1, // provider Edit
  'app/portal/settings/ai/prompts/page.tsx': 1, // prompt Delete
  'app/portal/operations/domains/page.tsx': 1, // Add Domain
  'app/portal/operations/certificates/page.tsx': 1, // Add Certificate
  'app/portal/operations/networks/page.tsx': 1, // Add Network
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.name.endsWith('.tsx')) out.push(full)
  }
  return out
}

/** Buttons in one file's source that are wired to nothing. */
export function unwiredButtons(source: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
  const tag = /<(button|Button)\b((?:[^>{]|\{[^}]*\})*)>/g
  let count = 0
  for (let m = tag.exec(code); m; m = tag.exec(code)) {
    const attrs = m[2]
    if (/onClick|type=["']submit|\{\.\.\.|href=|asChild|form=/.test(attrs)) continue
    if (/<Link\b[^>]*>\s*$/.test(code.slice(Math.max(0, m.index - 400), m.index))) continue
    count++
  }
  return count
}

describe('unwired buttons', () => {
  const files = [...walk(path.join(ROOT, 'app/portal')), ...walk(path.join(ROOT, 'components'))]
    .filter(f => !f.includes(`${path.sep}components${path.sep}ui${path.sep}`))
  const found: Record<string, number> = {}
  for (const f of files) {
    const n = unwiredButtons(fs.readFileSync(f, 'utf8'))
    if (n) found[path.relative(ROOT, f).split(path.sep).join('/')] = n
  }

  it('finds no unwired button outside the known list', () => {
    const extra = Object.entries(found).filter(([f, n]) => n > (KNOWN[f] ?? 0))
    expect(extra, 'wire these buttons to an action (or a <Link>)').toEqual([])
  })

  it('keeps the known list honest: lower a count when a button is wired', () => {
    const stale = Object.entries(KNOWN).filter(([f, n]) => (found[f] ?? 0) < n)
    expect(stale, 'these pages have fewer unwired buttons now: lower or remove their KNOWN entry').toEqual([])
  })

  it('recognises the patterns it relies on', () => {
    expect(unwiredButtons('<button className="x">Add</button>')).toBe(1)
    expect(unwiredButtons('<button onClick={() => go()}>Add</button>')).toBe(0)
    expect(unwiredButtons('<Button type="submit">Save</Button>')).toBe(0)
    expect(unwiredButtons('<Link href="/a">\n  <Button variant="secondary">Edit</Button>\n</Link>')).toBe(0)
    expect(unwiredButtons('{/* Every control is <Button size="md"> */}')).toBe(0)
  })
})
