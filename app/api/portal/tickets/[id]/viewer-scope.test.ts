import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The ticket page lists other records next to the ticket (recent tickets from
 * the same requester, similar tickets, suggested articles). Each list must be
 * limited to what the viewer may open, by the same rule as the ticket itself;
 * otherwise opening one ticket shows the titles of others.
 */
const file = readFileSync(join(__dirname, 'route.ts'), 'utf8')
/** The read handler only: the update handlers re-read the same ticket after their own check. */
const getStart = file.indexOf('export async function GET')
const nextExport = file.indexOf('export async function', getStart + 1)
const source = file.slice(getStart, nextExport === -1 ? undefined : nextExport)

/** Every SQL template literal in the route that reads from tickets. */
function ticketQueries(): string[] {
  const templates = source.match(/`[^`]*`/g) ?? []
  return templates.filter((t) => /\bFROM\s+tickets\s+t\b/i.test(t) && /\bSELECT\b/i.test(t))
}

describe('ticket detail: lists are limited to what the viewer may open', () => {
  it('finds the ticket queries it is meant to check', () => {
    expect(getStart).toBeGreaterThan(-1)
    // The ticket itself, recent tickets and similar tickets.
    expect(ticketQueries().length).toBeGreaterThanOrEqual(3)
  })

  it('applies the ticket access filter to every query on tickets', () => {
    const unscoped = ticketQueries().filter((q) => !/\$\{\w*[aA]ccess\.clause\}/.test(q))
    expect(unscoped.map((q) => q.slice(0, 120))).toEqual([])
  })

  it('suggests articles through the per-viewer knowledge base search', () => {
    expect(source).toMatch(/search_kb_articles_for_user\(/)
    expect(source).not.toMatch(/FROM\s+kb_articles\s+a\b[\s\S]{0,400}visibility IN \('public', 'internal'\)/)
  })
})
