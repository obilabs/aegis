import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SYNC_FILLED_LICENSE_FIELDS, isSynced, sourceLabel, syncFilledChanges } from '@/lib/services'

/**
 * The fields a sync fills on a license live twice: in licenses_sync_rule()
 * (the database refuses a person's change to them) and in
 * SYNC_FILLED_LICENSE_FIELDS (the screen shows them read-only and the API
 * refuses them first). This keeps the two in step.
 */
const initSql = readFileSync(join(__dirname, '..', 'database', 'init.sql'), 'utf8')

function personBranchFields(): string[] {
  const fn = /CREATE FUNCTION public\.licenses_sync_rule\(\)[\s\S]*?\n\$\$;/.exec(initSql)?.[0]
  expect(fn, 'licenses_sync_rule() is in init.sql').toBeTruthy()
  // The branch for a person on a synced license: "ELSIF OLD.source <> 'manual'".
  const branch = fn!.slice(fn!.indexOf("ELSIF OLD.source <> 'manual'"))
  const tuple = /IF \(([^)]*)\)\s+IS DISTINCT FROM/.exec(branch)?.[1]
  expect(tuple, 'the person branch compares a tuple of NEW fields').toBeTruthy()
  return tuple!.split(',').map(s => s.trim().replace(/^NEW\./, ''))
}

describe('license sync rule', () => {
  it('the database and the screen agree on the fields a sync fills', () => {
    const bookkeeping = ['external_id', 'last_synced_at']
    const inSql = personBranchFields().filter(f => !bookkeeping.includes(f))
    expect([...inSql].sort()).toEqual([...SYNC_FILLED_LICENSE_FIELDS].sort())
  })

  it('init.sql gives licenses seat_unit seat and source manual by default, and source on item_links', () => {
    const table = /CREATE TABLE public\.licenses \(([\s\S]*?)\n\);/.exec(initSql)?.[1] ?? ''
    expect(table).toMatch(/seat_unit character varying\(30\) DEFAULT 'seat'::character varying NOT NULL/)
    expect(table).toMatch(/source character varying\(50\) DEFAULT 'manual'::character varying NOT NULL/)
    expect(table).toMatch(/external_id character varying\(255\)/)
    expect(table).toMatch(/last_synced_at timestamp with time zone/)
    const links = /CREATE TABLE public\.item_links \(([\s\S]*?)\n\);/.exec(initSql)?.[1] ?? ''
    expect(links).toMatch(/source character varying\(50\) DEFAULT 'manual'::character varying NOT NULL/)
    expect(initSql).toMatch(/CREATE TRIGGER trg_licenses_sync_rule BEFORE INSERT OR DELETE OR UPDATE ON public\.licenses/)
    expect(initSql).toMatch(/CREATE TRIGGER trg_item_links_sync_rule BEFORE INSERT OR DELETE OR UPDATE ON public\.item_links/)
  })

  it('a change to a synced license names the sync-filled fields it touches; a manual license has none', () => {
    const synced = { source: 'google_workspace' }
    expect(syncFilledChanges(synced, { cost: 5, notes: 'x' })).toEqual([])
    expect(syncFilledChanges(synced, { name: 'x', seat_count: 3, cost: 5 })).toEqual(['name', 'seat_count'])
    expect(syncFilledChanges(synced, { is_active: false })).toEqual(['is_active'])
    expect(syncFilledChanges({ source: 'manual' }, { name: 'x', seat_count: 3 })).toEqual([])
  })

  it('shows where a synced license came from, and nothing for a manual one', () => {
    expect(isSynced({ source: 'manual', last_synced_at: null })).toBe(false)
    expect(sourceLabel({ source: 'manual', last_synced_at: null })).toBeNull()
    expect(sourceLabel({ source: 'google_workspace', last_synced_at: null })).toBe('from google_workspace')
    expect(sourceLabel({ source: 'google_workspace', last_synced_at: '2026-12-13T10:00:00Z' })).toMatch(/^from google_workspace, synced /)
  })
})
