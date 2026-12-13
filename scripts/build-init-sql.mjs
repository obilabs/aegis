#!/usr/bin/env node
/**
 * Rebuilds database/init.sql from a schema-only dump of a database that has
 * the @obilabs/core SQL and Aegis's own schema applied.
 *
 *   pg_dump --schema-only --no-owner --no-privileges --exclude-schema=pgboss "$DB" \
 *     | node scripts/build-init-sql.mjs
 *
 * init.sql holds Aegis's tables only. The core tables, functions and triggers
 * are applied first by scripts/apply-core.mjs (applyCoreSql), so this drops
 * every dump object that belongs to core: the core tables (with their
 * indexes, constraints and triggers) and the functions and sequences the core
 * SQL files create. A foreign key from an Aegis table to a core table stays.
 *
 * Everything in init.sql above the "BEGIN DUMP" marker and below the
 * "END DUMP" marker (header, seed rows, the audit_log ACL) is kept as it is.
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const initPath = join(root, 'database', 'init.sql')
const BEGIN = '-- ======== BEGIN DUMP (scripts/build-init-sql.mjs) ========'
const END = '-- ======== END DUMP ========'

const require = createRequire(join(root, 'package.json'))
const coreSqlDir = join(dirname(require.resolve('@obilabs/core/package.json')), 'sql', 'core')
const coreSql = readdirSync(coreSqlDir).filter(f => f.endsWith('.sql')).sort()
  .map(f => readFileSync(join(coreSqlDir, f), 'utf8')).join('\n')

const coreTables = new Set([...coreSql.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)/g)].map(m => m[1]))
const coreFunctions = new Set([...coreSql.matchAll(/CREATE OR REPLACE FUNCTION (\w+)/g)].map(m => m[1]))
const coreSequences = new Set([...coreSql.matchAll(/CREATE SEQUENCE IF NOT EXISTS (\w+)/g)].map(m => m[1]))

const dump = readFileSync(0, 'utf8').replace(/\r\n/g, '\n')

// pg_dump writes each object as a block that starts with
//   --
//   -- Name: <name>; Type: <TYPE>; Schema: public; Owner: -
//   --
const parts = dump.split(/\n(?=--\n-- (?:Name|Data for Name): )/)
const kept = []
const dropped = []
for (const part of parts) {
  const head = part.match(/^--\n-- Name: (.+?); Type: ([A-Z ]+); Schema: /)
  if (!head) {
    kept.push(part)
    continue
  }
  const [, name, type] = head
  const first = name.split(/[ (]/)[0].replace(/"/g, '')
  let core = false
  if (type === 'FUNCTION') core = coreFunctions.has(first)
  else if (type === 'SEQUENCE' || type === 'SEQUENCE OWNED BY' || type === 'SEQUENCE SET') core = coreSequences.has(first)
  else if (type === 'INDEX') {
    // Named by the index; the table is in the statement.
    const on = part.match(/ ON (?:ONLY )?public\.("?)(\w+)\1/)
    core = !!on && coreTables.has(on[2])
  } else if (['TABLE', 'CONSTRAINT', 'TRIGGER', 'DEFAULT', 'COMMENT'].includes(type)) {
    // "<table> <object>" for indexes, constraints, triggers and defaults.
    core = coreTables.has(first)
    if (type === 'COMMENT') core = core || coreFunctions.has(first)
  } else if (type === 'FK CONSTRAINT') {
    core = coreTables.has(first)
  }
  if (core) dropped.push(`${type} ${name}`)
  else kept.push(part)
}

const body = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
const current = readFileSync(initPath, 'utf8').replace(/\r\n/g, '\n')
const b = current.indexOf(BEGIN)
const e = current.indexOf(END)
if (b < 0 || e < 0 || e < b) {
  console.error(`database/init.sql has no "${BEGIN}" ... "${END}" markers`)
  process.exit(1)
}
const next = `${current.slice(0, b + BEGIN.length)}\n\n${body}\n\n${current.slice(e)}`
writeFileSync(initPath, next)
console.error(`init.sql rebuilt: kept ${kept.length} dump blocks, dropped ${dropped.length} core objects`)
