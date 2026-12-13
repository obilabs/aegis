/**
 * Every audit action Aegis writes is named `<thing>.<verb>`, the format the
 * core audit log accepts (`auditAction` in @obilabs/core, the same pattern as
 * the CHECK in its audit_logs table). A name in any other shape would be
 * refused once the audit log moves onto the core table, so it fails here
 * first.
 *
 * The scan reads the source: every logAudit / logAuditOnClient / logAuthEvent
 * call and every `action` a raw audit INSERT passes, and checks each string
 * literal in its `action` value. A computed action must be one of the
 * literals (a conditional between two names is fine). The two built at run
 * time are checked from their sources: AUTH_ACTIONS (lib/audit.ts) and the
 * operations records' `${noun}.create|update|delete` (lib/operations-records.ts).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'
import { auditAction } from '@obilabs/core'
import { AUTH_ACTIONS } from '@/lib/audit'
import { OPERATIONS_RECORDS } from '@/lib/operations-records'

const ROOT = join(__dirname, '..')
const DIRS = ['app', 'lib', 'mcp']

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (name !== 'node_modules') out.push(...sourceFiles(p))
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(p)
    }
  }
  return out
}

/** The text of the call starting at `open` (the index of its "("). */
function callText(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++
    else if (src[i] === ')' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

/** The value expression of the top-level `action:` key in a call's text. */
function actionValue(call: string): string | null {
  const m = /\baction\s*:/.exec(call)
  if (!m) return null
  let depth = 0
  let i = m.index + m[0].length
  const start = i
  for (; i < call.length; i++) {
    const c = call[i]
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) {
      if (depth === 0) break
      depth--
    } else if (c === ',' && depth === 0) break
  }
  return call.slice(start, i)
}

/** Split on commas that are not inside brackets, parentheses or strings. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      if (c === quote) quote = null
    } else if (c === "'" || c === '"' || c === '`') quote = c
    else if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) depth--
    else if (c === ',' && depth === 0) {
      parts.push(text.slice(start, i))
      start = i + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** The text of the bracketed list starting at `open` (the index of its "["). */
function bracketText(src: string, open: number): string {
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === '[') depth++
    else if (src[i] === ']' && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

const literals = (expr: string) => [...expr.matchAll(/'([^'\n]*)'|"([^"\n]*)"/g)].map(m => m[1] ?? m[2])

function auditActionsInSource(): Array<{ file: string; action: string }> {
  const found: Array<{ file: string; action: string }> = []
  for (const dir of DIRS) {
    for (const file of sourceFiles(join(ROOT, dir))) {
      const src = readFileSync(file, 'utf8')
      const rel = relative(ROOT, file).replace(/\\/g, '/')
      if (rel === 'lib/audit.ts') continue
      for (const m of src.matchAll(/\b(logAudit|logAuditOnClient|logAuthEvent)\s*\(/g)) {
        const call = callText(src, m.index! + m[0].length - 1)
        const value = actionValue(call)
        if (value) for (const a of literals(value)) found.push({ file: rel, action: a })
      }
      // Raw INSERTs into the audit log: the value in the `action` column's
      // position, either a literal in the SQL or the matching parameter.
      for (const m of src.matchAll(/INSERT INTO audit_logs?\s*\(([^)]*)\)\s*VALUES\s*\(/g)) {
        const columns = m[1].split(',').map(c => c.trim())
        const at = columns.indexOf('action')
        if (at < 0) continue
        const valuesOpen = m.index! + m[0].length - 1
        const values = splitTopLevel(callText(src, valuesOpen).slice(1, -1))
        const value = (values[at] ?? '').trim()
        const param = /^\$(\d+)/.exec(value)
        if (!param) {
          for (const a of literals(value)) found.push({ file: rel, action: a })
          continue
        }
        // The parameter array follows the SQL string: `..., [p1, p2, ...]`.
        const rest = src.slice(valuesOpen)
        const arrayOpen = rest.indexOf('[')
        const params = splitTopLevel(bracketText(rest, arrayOpen).slice(1, -1))
        for (const a of literals(params[Number(param[1]) - 1] ?? '')) found.push({ file: rel, action: a })
      }
    }
  }
  return found
}

describe('audit action names', () => {
  const found = auditActionsInSource()

  it('the scan finds the audit calls (guards against a scan that matches nothing)', () => {
    expect(found.length).toBeGreaterThan(40)
  })

  it('every audit action in app/, lib/ and mcp/ is <thing>.<verb>', () => {
    const bad = found.filter(f => !auditAction.safeParse(f.action).success)
    expect(bad).toEqual([])
  })

  it('every sign-in lifecycle action is <thing>.<verb>', () => {
    const bad = AUTH_ACTIONS.filter(a => !auditAction.safeParse(a).success)
    expect(bad).toEqual([])
  })

  it('every operations record action is <thing>.<verb>', () => {
    const actions = Object.values(OPERATIONS_RECORDS).flatMap(r =>
      ['create', 'update', 'delete'].map(verb => `${r.noun}.${verb}`))
    expect(actions.length).toBeGreaterThan(0)
    expect(actions.filter(a => !auditAction.safeParse(a).success)).toEqual([])
  })
})
