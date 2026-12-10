/**
 * Reading and changing the organization's AI prompts (ai_prompt_versions,
 * migration 106). The prompts and our defaults are in lib/ai-prompts.ts.
 */

import { createHash } from 'crypto'
import { pool, queryOne } from '@/lib/db'
import { AI_PROMPTS, type AiPromptKey } from '@/lib/ai-prompts'

export type PromptAction = 'saved' | 'reset' | 'restored' | 'carried_over'

export interface PromptVersion {
  id: string
  prompt_key: AiPromptKey
  instructions: string | null
  default_hash: string
  action: PromptAction
  restored_from: string | null
  created_by: string | null
  created_by_name: string | null
  created_at: string
}

export function defaultHash(key: AiPromptKey): string {
  return createHash('sha256').update(AI_PROMPTS[key].defaultInstructions, 'utf8').digest('hex')
}

/**
 * The instructions the AI should use for this prompt: the organization's
 * latest saved version, or our default. Never throws: if the table cannot be
 * read the default is used, so a database problem cannot switch the AI off.
 */
export async function getPromptInstructions(key: AiPromptKey): Promise<string> {
  try {
    const row = await queryOne<{ instructions: string | null }>(
      `SELECT instructions FROM ai_prompt_versions
        WHERE prompt_key = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [key],
    )
    const text = row?.instructions?.trim()
    return text ? text : AI_PROMPTS[key].defaultInstructions
  } catch (err) {
    console.error(`[ai-prompts] could not read ${key}, using the default:`, err)
    return AI_PROMPTS[key].defaultInstructions
  }
}

const VERSION_COLUMNS = `v.id, v.prompt_key, v.instructions, v.default_hash, v.action,
  v.restored_from, v.created_by,
  COALESCE(NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email) AS created_by_name,
  v.created_at`

/** Every version of one prompt, newest first. */
export async function listVersions(key: AiPromptKey, limit = 50): Promise<PromptVersion[]> {
  const r = await pool.query<PromptVersion>(
    `SELECT ${VERSION_COLUMNS}
       FROM ai_prompt_versions v LEFT JOIN users u ON u.id = v.created_by
      WHERE v.prompt_key = $1
      ORDER BY v.created_at DESC, v.id DESC
      LIMIT $2`,
    [key, limit],
  )
  return r.rows
}

/** The latest version of each prompt that has one. */
export async function latestVersions(): Promise<Map<AiPromptKey, PromptVersion>> {
  const r = await pool.query<PromptVersion>(
    `SELECT DISTINCT ON (v.prompt_key) ${VERSION_COLUMNS}
       FROM ai_prompt_versions v LEFT JOIN users u ON u.id = v.created_by
      ORDER BY v.prompt_key, v.created_at DESC, v.id DESC`,
  )
  return new Map(r.rows.map((row) => [row.prompt_key, row]))
}

export type ChangeRequest =
  | { kind: 'save'; instructions: string }
  | { kind: 'reset' }
  | { kind: 'restore'; versionId: string }

export type ChangeResult =
  | { ok: true; version: PromptVersion; previous: PromptVersion | null }
  | { ok: false; status: 404 | 409; error: string }

/**
 * Append a new version. `baseVersionId` is the version the admin was looking
 * at (null when they saw our default with no history): if someone else has
 * changed the prompt since, nothing is written and the caller gets a 409, so
 * one admin cannot silently overwrite another.
 */
export async function changePrompt(
  key: AiPromptKey,
  change: ChangeRequest,
  userId: string,
  baseVersionId: string | null,
): Promise<ChangeResult> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // One writer per prompt at a time, so the "has it changed?" check holds.
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('ai_prompt:' || $1))`, [key])

    const latest = await client.query<PromptVersion>(
      `SELECT ${VERSION_COLUMNS}
         FROM ai_prompt_versions v LEFT JOIN users u ON u.id = v.created_by
        WHERE v.prompt_key = $1 ORDER BY v.created_at DESC, v.id DESC LIMIT 1`,
      [key],
    )
    const previous = latest.rows[0] ?? null
    if ((previous?.id ?? null) !== baseVersionId) {
      await client.query('ROLLBACK')
      return { ok: false, status: 409, error: 'Someone else changed this prompt after you opened it. Reload to see their version.' }
    }

    let instructions: string | null
    let action: PromptAction
    let restoredFrom: string | null = null
    if (change.kind === 'save') {
      instructions = change.instructions.trim()
      action = 'saved'
    } else if (change.kind === 'reset') {
      instructions = null
      action = 'reset'
    } else {
      const old = await client.query<{ instructions: string | null }>(
        `SELECT instructions FROM ai_prompt_versions WHERE id = $1 AND prompt_key = $2`,
        [change.versionId, key],
      )
      if (old.rowCount === 0) {
        await client.query('ROLLBACK')
        return { ok: false, status: 404, error: 'That version does not exist.' }
      }
      // Restoring a reset row means going back to our default.
      instructions = old.rows[0].instructions
      action = instructions === null ? 'reset' : 'restored'
      restoredFrom = change.versionId
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO ai_prompt_versions
         (prompt_key, instructions, default_hash, action, restored_from, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [key, instructions, defaultHash(key), action, restoredFrom, userId],
    )
    const row = await client.query<PromptVersion>(
      `SELECT ${VERSION_COLUMNS}
         FROM ai_prompt_versions v LEFT JOIN users u ON u.id = v.created_by
        WHERE v.id = $1`,
      [inserted.rows[0].id],
    )
    await client.query('COMMIT')
    return { ok: true, version: row.rows[0], previous }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}
