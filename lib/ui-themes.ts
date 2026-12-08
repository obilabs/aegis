/**
 * Themes in Aegis: the organisation's own themes, the theme the organisation
 * uses, and each person's light / dark / system choice. Built-in themes come
 * from @obilabs/ui-foundation and are never stored.
 */
import { randomBytes } from 'node:crypto'
import { pool } from '@/lib/db'
import { PRODUCT_DEFAULTS, isModePreference, isThemeId, type CustomTheme, type ModePreference } from '@obilabs/ui-foundation'

export interface StoredTheme extends CustomTheme {
  created_at: string
  updated_at: string
}

export function newThemeKey(): string {
  return `custom-${randomBytes(5).toString('hex')}`
}

export async function listThemes(orgId: string): Promise<StoredTheme[]> {
  const r = await pool.query(
    `SELECT theme_key AS id, name, accent, created_at, updated_at
       FROM ui_themes
      WHERE organization_id = $1 AND deleted_at IS NULL
      ORDER BY lower(name)`,
    [orgId],
  )
  return r.rows
}

export async function getTheme(orgId: string, key: string): Promise<StoredTheme | null> {
  const r = await pool.query(
    `SELECT theme_key AS id, name, accent, created_at, updated_at
       FROM ui_themes
      WHERE organization_id = $1 AND theme_key = $2 AND deleted_at IS NULL`,
    [orgId, key],
  )
  return r.rows[0] ?? null
}

/**
 * The theme the organisation uses: a built-in id or a live custom theme's
 * key. Falls back to the Aegis default when none is set, or the one set has
 * since been removed.
 */
export async function getOrganizationTheme(orgId: string, live: StoredTheme[]): Promise<string> {
  const r = await pool.query(`SELECT theme_key FROM ui_theme_settings WHERE organization_id = $1`, [orgId])
  const key: string | undefined = r.rows[0]?.theme_key
  if (key && (isThemeId(key) || live.some((t) => t.id === key))) return key
  return PRODUCT_DEFAULTS.aegis.theme
}

/** The person's light / dark / system choice, or null if they have not made one. */
export async function getModePreference(orgId: string, userId: string): Promise<ModePreference | null> {
  const r = await pool.query(`SELECT theme_mode FROM users WHERE id = $1 AND organization_id = $2`, [userId, orgId])
  const mode = r.rows[0]?.theme_mode
  return isModePreference(mode) ? mode : null
}

/** Postgres unique-violation on the live-name index. */
export function isDuplicateName(error: unknown): boolean {
  return (error as { code?: string; constraint?: string })?.code === '23505'
}
