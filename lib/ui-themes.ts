/**
 * The organisation's custom themes. Built-in themes come from
 * @obilabs/ui-foundation and are never stored; only custom ones live here.
 */
import { randomBytes } from 'node:crypto'
import { pool } from '@/lib/db'
import type { CustomTheme } from '@obilabs/ui-foundation'

export interface StoredTheme extends CustomTheme {
  created_at: string
  updated_at: string
}

export function newThemeKey(): string {
  return `custom-${randomBytes(5).toString('hex')}`
}

export async function listThemes(orgId: string): Promise<StoredTheme[]> {
  const r = await pool.query(
    `SELECT theme_key AS id, name, mode, accent, created_at, updated_at
       FROM ui_themes
      WHERE organization_id = $1 AND deleted_at IS NULL
      ORDER BY lower(name)`,
    [orgId],
  )
  return r.rows
}

export async function getTheme(orgId: string, key: string): Promise<StoredTheme | null> {
  const r = await pool.query(
    `SELECT theme_key AS id, name, mode, accent, created_at, updated_at
       FROM ui_themes
      WHERE organization_id = $1 AND theme_key = $2 AND deleted_at IS NULL`,
    [orgId, key],
  )
  return r.rows[0] ?? null
}

/** Postgres unique-violation on the live-name index. */
export function isDuplicateName(error: unknown): boolean {
  return (error as { code?: string; constraint?: string })?.code === '23505'
}
