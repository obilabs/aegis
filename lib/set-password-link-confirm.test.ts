/**
 * Creating a set-password link from Settings > Users asks in the Modal
 * primitive, not the browser's confirm() (which tests and some browsers
 * suppress, and which cannot be styled or read by assistive tech the same
 * way). Fails if the users page goes back to confirm().
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const page = readFileSync(join(__dirname, '..', 'app', 'portal', 'settings', 'users', 'page.tsx'), 'utf8')

describe('set-password link confirmation', () => {
  it('uses the Modal primitive, not confirm()', () => {
    expect(page).not.toMatch(/\bconfirm\(/)
    expect(page).toMatch(/Create a set-password link\?/)
    expect(page).toMatch(/<Modal\b/)
  })
})
