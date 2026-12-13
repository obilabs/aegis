#!/usr/bin/env node
/**
 * Applies the @obilabs/core SQL to DATABASE_URL and records each file in
 * schema_migrations as core/NNN. Idempotent: the core SQL can run again on a
 * database that already has it, so this runs on every start, before
 * database/init.sql (fresh install) and before database/migrations.
 *
 *   DATABASE_URL=postgres://... node scripts/apply-core.mjs
 */
import pg from 'pg'
import { applyCoreSql } from '@obilabs/core/db'

const url = process.env.DATABASE_URL
if (!url) {
  console.error('  ERROR: DATABASE_URL not set')
  process.exit(1)
}

const client = new pg.Client({ connectionString: url })
try {
  await client.connect()
  const applied = await applyCoreSql(client)
  console.log(applied.length ? `  core SQL applied: ${applied.join(', ')}` : '  core SQL up to date.')
} catch (err) {
  console.error(`  ERROR: core SQL failed: ${err.message}`)
  process.exitCode = 1
} finally {
  await client.end().catch(() => {})
}
