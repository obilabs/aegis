/**
 * AI provider API keys at rest.
 *
 * Keys are sealed with the credential vault's AES-256-GCM key (lib/encryption.ts)
 * and stored in ai_providers.api_key_encrypted with a version prefix. Read a key
 * only through openApiKey(); write one only through sealApiKey().
 * lib/ai-provider-keys.test.ts fails if code elsewhere reads the column directly.
 */
import { encrypt, decrypt } from '@/lib/encryption'
import { query } from '@/lib/db'

const PREFIX = 'enc:v1:'

export function isSealed(stored: string | null | undefined): boolean {
  return typeof stored === 'string' && stored.startsWith(PREFIX)
}

/** Plain key from the form → value to store. Blank → null (no key). */
export function sealApiKey(plain: string | null | undefined): string | null {
  const key = (plain ?? '').trim()
  return key === '' ? null : PREFIX + encrypt(key)
}

/**
 * Stored value → plain key for the outgoing request. A value from before keys
 * were sealed is returned as it is until sealStoredApiKeys() has converted it.
 */
export function openApiKey(stored: string | null | undefined): string | null {
  if (!stored) return null
  return isSealed(stored) ? decrypt(stored.slice(PREFIX.length)) : stored
}

/**
 * Convert any key still stored as entered. Runs at startup; safe to run again.
 * Returns how many rows it converted.
 */
export async function sealStoredApiKeys(): Promise<number> {
  const rows = await query<{ id: string; api_key_encrypted: string }>(
    `SELECT id, api_key_encrypted FROM ai_providers
     WHERE api_key_encrypted IS NOT NULL AND api_key_encrypted <> '' AND api_key_encrypted NOT LIKE 'enc:v1:%'`)
  for (const r of rows) {
    await query(
      `UPDATE ai_providers SET api_key_encrypted = $2 WHERE id = $1 AND api_key_encrypted = $3`,
      [r.id, sealApiKey(r.api_key_encrypted), r.api_key_encrypted])
  }
  return rows.length
}
