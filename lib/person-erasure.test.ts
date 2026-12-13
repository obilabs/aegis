/**
 * Every foreign key to people in database/init.sql is decided: either
 * aegis_erase_person() clears the rows, or KEPT_PERSON_REFERENCES says why
 * they stay. A table added with a person reference and no decision fails here.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEPT_PERSON_REFERENCES, erasePerson, erasureRefusal } from './person-erasure'

const INIT_SQL = readFileSync(join(__dirname, '..', 'database', 'init.sql'), 'utf8')

/** `table.column` of every foreign key in init.sql that references people. */
function personForeignKeys(): string[] {
  const re = /ALTER TABLE ONLY public\.(\w+)\s+ADD CONSTRAINT \w+ FOREIGN KEY \((\w+)\) REFERENCES public\.people\(id\)/g
  return [...INIT_SQL.matchAll(re)].map(m => `${m[1]}.${m[2]}`)
}

/** The body of aegis_erase_person. */
function eraseFunctionBody(): string {
  const start = INIT_SQL.indexOf('CREATE FUNCTION public.aegis_erase_person(')
  expect(start, 'aegis_erase_person is not in database/init.sql').toBeGreaterThan(-1)
  const bodyStart = INIT_SQL.indexOf('$$', start)
  const bodyEnd = INIT_SQL.indexOf('$$', bodyStart + 2)
  return INIT_SQL.slice(bodyStart, bodyEnd)
}

/** `table.column` pairs aegis_erase_person deletes by (DELETE FROM t WHERE ... column ...). */
function clearedByErase(): string[] {
  const body = eraseFunctionBody()
  const out: string[] = []
  for (const m of body.matchAll(/DELETE FROM (\w+) WHERE ([^;]+);/g)) {
    for (const c of m[2].matchAll(/\b(\w+)\s*=\s*p_person_id\b/g)) out.push(`${m[1]}.${c[1]}`)
  }
  return out
}

const kept = KEPT_PERSON_REFERENCES.map(k => `${k.table}.${k.column}`)

describe('person references and erasure', () => {
  it('finds the foreign keys and the deletes (the parse works)', () => {
    expect(personForeignKeys().length).toBeGreaterThan(5)
    expect(clearedByErase()).toContain('kb_contributors.contact_id')
  })

  it('every foreign key to people is cleared by aegis_erase_person or listed as kept', () => {
    const cleared = new Set(clearedByErase())
    const undecided = personForeignKeys().filter(fk => !cleared.has(fk) && !kept.includes(fk))
    expect(undecided, 'add these to aegis_erase_person or KEPT_PERSON_REFERENCES').toEqual([])
  })

  it('nothing is both cleared and kept', () => {
    const cleared = new Set(clearedByErase())
    expect(kept.filter(k => cleared.has(k))).toEqual([])
  })

  it('every kept reference still exists as a foreign key', () => {
    const fks = new Set(personForeignKeys())
    expect(kept.filter(k => !fks.has(k))).toEqual([])
  })

  it('gives every kept reference a reason', () => {
    for (const k of KEPT_PERSON_REFERENCES) expect(k.why.length).toBeGreaterThan(10)
  })

  it("removes the person's links to other items", () => {
    expect(eraseFunctionBody()).toMatch(/DELETE FROM item_links WHERE[^;]*'contact'/)
  })
})

describe('erasePerson', () => {
  it('calls aegis_erase_person on the given client with the person and the actor', async () => {
    const query = vi.fn(async () => ({ rows: [{ result: { removed: { team_members: 2 }, audit_log_id: 'a-1' } }] }))
    const r = await erasePerson({ query }, 'p-1', 'acc-1')
    expect(query).toHaveBeenCalledWith('SELECT aegis_erase_person($1, $2) AS result', ['p-1', 'acc-1'])
    expect(r).toEqual({ removed: { team_members: 2 }, audit_log_id: 'a-1' })
  })

  it('passes a refusal through', async () => {
    const query = vi.fn(async () => { throw new Error('boom') })
    await expect(erasePerson({ query }, 'p-1', 'acc-1')).rejects.toThrow('boom')
  })
})

describe('erasureRefusal', () => {
  const err = (code: string, message: string, constraint?: string) => Object.assign(new Error(message), { code, constraint })

  it('legal hold is a 409', () => {
    expect(erasureRefusal(err('23514', 'aegis_erase_person: person x is on legal hold', 'aegis_person_legal_hold'))?.status).toBe(409)
  })
  it('not deleted first is a 409', () => {
    expect(erasureRefusal(err('23514', 'erase_person: delete the person before erasing them'))?.status).toBe(409)
  })
  it('not an owner or admin is a 403', () => {
    expect(erasureRefusal(err('42501', 'erase_person: only an active owner or admin erases a person'))?.status).toBe(403)
  })
  it('self is a 403 with its own message', () => {
    const r = erasureRefusal(err('42501', 'erase_person: nobody erases themselves'))
    expect(r).toEqual({ status: 403, message: 'You cannot erase yourself.' })
  })
  it('the last owner is a 409', () => {
    expect(erasureRefusal(err('42501', 'the last owner cannot be removed: grant owner to someone else first'))?.status).toBe(409)
  })
  it('anything else is not a refusal', () => {
    expect(erasureRefusal(new Error('connection reset'))).toBeNull()
  })
})
