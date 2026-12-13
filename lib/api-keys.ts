/**
 * API Key Utilities
 *
 * Generates, hashes, and manages API keys for the Aegis platform.
 * Keys use the format: aegis_[8chars]_[32chars]
 * Only the SHA-256 hash is stored; the full key is shown once at creation.
 */

import { createFixedWindowLimiter } from '@/lib/rate-limit'
import { createHash, randomBytes } from 'crypto'
import { query, queryOne } from '@/lib/db'

// ---------------------------------------------------------------------------
// Key Generation
// ---------------------------------------------------------------------------

/**
 * Generate a new API key with a prefix and SHA-256 hash.
 *
 * Key format: aegis_XXXXXXXX_YYYYYYYYYYYYYYYYYYYYYYYYYYYYYYYY
 *   - 8 hex chars (random)
 *   - 32 hex chars (random)
 * Prefix (first 12 chars of the full key): e.g. "aegis_a1b2c3d4"
 */
export function generateApiKey(): { fullKey: string; prefix: string; hash: string } {
  const part1 = randomBytes(4).toString('hex')       // 8 hex chars
  const part2 = randomBytes(16).toString('hex')       // 32 hex chars
  const fullKey = `aegis_${part1}_${part2}`
  const prefix = fullKey.slice(0, 13)                 // "aegis_" + first 7 hex = 13 chars (fits varchar(10) prefix col if we trim, but spec says first 12)
  const hash = hashApiKey(fullKey)

  return {
    fullKey,
    prefix: fullKey.slice(0, 12),                     // e.g. "aegis_a1b2c3"
    hash,
  }
}

/**
 * SHA-256 hash of a full API key (hex-encoded).
 */
export function hashApiKey(key: string): string {
  return createHash('sha256').update(key).digest('hex')
}

// ---------------------------------------------------------------------------
// Rate Limiting (per minute, in memory)
// ---------------------------------------------------------------------------

/**
 * Check whether an API key has gone over its limit for the current minute.
 * The limit is api_keys.rate_limit_per_minute (Settings > API keys says
 * "requests per minute"); 0 or less means no limit. In memory, per process:
 * a restart starts a fresh window.
 *
 * Returns true if the request is ALLOWED, false if rate-limited.
 */

export const API_KEY_RATE_WINDOW_MS = 60 * 1000
const apiKeyLimiter = createFixedWindowLimiter({ windowMs: API_KEY_RATE_WINDOW_MS })

export function checkRateLimit(apiKeyId: string, limit: number): boolean {
  return apiKeyLimiter.hit(apiKeyId, limit)
}

// ---------------------------------------------------------------------------
// Usage Recording
// ---------------------------------------------------------------------------

/**
 * Update `last_used_at` on the API key record.
 * Fire-and-forget — callers should not await in the critical path.
 */
export async function recordApiKeyUsage(apiKeyId: string): Promise<void> {
  try {
    await query(
      'UPDATE api_keys SET last_used_at = NOW() WHERE id = $1',
      [apiKeyId]
    )
  } catch (err) {
    console.error('Failed to record API key usage:', err)
  }
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

export interface ApiKeyRecord {
  id: string
  organization_id: string
  name: string
  key_prefix: string
  key_type: string
  scopes: string[]
  rate_limit_per_minute: number | null
  expires_at: string | null
  last_used_at: string | null
  created_by: string | null
  created_at: string
  ai_context_level: string
}

/**
 * Validate a raw API key against the database.
 * Returns the key record if valid, or null if not found / revoked / expired.
 */
export async function validateApiKeyFromHash(rawKey: string): Promise<ApiKeyRecord | null> {
  const hash = hashApiKey(rawKey)

  const row = await queryOne<ApiKeyRecord>(
    `SELECT k.id, k.organization_id, k.name, k.key_prefix, k.key_type, k.scopes,
            k.rate_limit_per_minute, k.expires_at, k.last_used_at, k.created_by,
            k.created_at, COALESCE(d.ai_context_level, 'end_user') AS ai_context_level
     FROM api_keys k
     LEFT JOIN aegis_api_key_details d ON d.api_key_id = k.id
     WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
    [hash]
  )

  if (!row) return null

  // Check expiry
  if (row.expires_at && new Date(row.expires_at) < new Date()) {
    return null
  }

  return row
}
