/**
 * Writes docs/access-matrix.md from lib/access-matrix.ts.
 *
 *   pnpm docs:access-matrix
 *
 * lib/access-matrix.test.ts fails when the committed file differs.
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderAccessMatrix } from '../lib/access-matrix-doc'

const target = join(__dirname, '..', 'docs', 'access-matrix.md')
writeFileSync(target, renderAccessMatrix())
console.log(`wrote ${target}`)
