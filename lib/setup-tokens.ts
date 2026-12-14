/**
 * One-time set-password tokens (spec: admin-password-onboarding).
 *
 * Admins never learn a user's password. Create-user and reset both mint a
 * single-use, expiring token; the raw value is returned exactly once (inside a
 * link) and only its SHA-256 hash is stored. The user redeems the link to set
 * their own password.
 */
import { createHash, randomBytes } from 'node:crypto'
import { pool } from '@/lib/db'
import type { PoolClient } from 'pg'

const DEFAULT_TTL_HOURS = 72

export type TokenPurpose = 'invite' | 'reset'

/** SHA-256 hex of the raw token — what we store and look up on. */
function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

/** Build the public set-password URL. */
function setPasswordUrl(baseUrl: string, rawToken: string): string {
  return `${baseUrl.replace(/\/$/, '')}/set-password/${rawToken}`
}

const LOCAL_HOST = /^(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\])$/i

/**
 * The public address of this install, for every set-password link Aegis
 * emails or shows: `BETTER_AUTH_URL` and nothing else. A request header
 * (a forwarded host) never decides where a link points. A production
 * install on a local address gets no link until the address is set, unless
 * `AEGIS_ALLOW_LOCAL_URL=true` says it is a test install on this machine;
 * instrumentation.ts says so at start-up.
 */
export function configuredPublicUrl(env: Record<string, string | undefined> = process.env): { url: string } | { error: string } {
  const configured = env.BETTER_AUTH_URL?.trim()
  if (!configured) {
    return { error: 'Set BETTER_AUTH_URL to the address people use to reach Aegis; links cannot be made without it.' }
  }
  let host: string
  try {
    host = new URL(configured).hostname
  } catch {
    return { error: `BETTER_AUTH_URL is not a valid address (${configured}).` }
  }
  if (LOCAL_HOST.test(host) && env.NODE_ENV === 'production' && env.AEGIS_ALLOW_LOCAL_URL !== 'true') {
    return {
      error: `BETTER_AUTH_URL is a local address (${configured}); set it to the address people use to reach Aegis. ` +
        'Links are not made until then. A test install on this machine only can set AEGIS_ALLOW_LOCAL_URL=true.',
    }
  }
  return { url: configured.replace(/\/$/, '') }
}

/** The configured public address, or null when there is none (configuredPublicUrl says why). */
export function publicBaseUrl(): string | null {
  const r = configuredPublicUrl()
  return 'url' in r ? r.url : null
}

/** Why there is no public address, for a refusal. */
export function publicUrlProblem(): string {
  const r = configuredPublicUrl()
  return 'error' in r ? r.error : ''
}

/**
 * Mint a token for a user, invalidating any prior unused token of the same
 * purpose so only the newest link works. Returns the raw token and the link.
 */
export async function mintToken(params: {
  userId: string
  orgId: string
  purpose: TokenPurpose
  createdBy: string
  baseUrl: string
  ttlHours?: number
  /** A client inside the caller's transaction (the caller commits); else one of its own. */
  db?: PoolClient
}): Promise<{ rawToken: string; url: string; expiresAt: Date }> {
  const rawToken = randomBytes(32).toString('base64url')
  const tokenHash = hashToken(rawToken)
  const ttl = params.ttlHours ?? DEFAULT_TTL_HOURS
  const own = !params.db
  const client = params.db ?? await pool.connect()
  try {
    if (own) await client.query('BEGIN')
    // Invalidate prior unused tokens of the same purpose for this user.
    await client.query(
      `UPDATE password_setup_tokens SET used_at = NOW()
       WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
      [params.userId, params.purpose],
    )
    const res = await client.query<{ expires_at: Date }>(
      `INSERT INTO password_setup_tokens
         (organization_id, user_id, token_hash, purpose, expires_at, created_by)
       VALUES ($1, $2, $3, $4, NOW() + ($5 || ' hours')::interval, $6)
       RETURNING expires_at`,
      [params.orgId, params.userId, tokenHash, params.purpose, String(ttl), params.createdBy],
    )
    if (own) await client.query('COMMIT')
    return {
      rawToken,
      url: setPasswordUrl(params.baseUrl, rawToken),
      expiresAt: res.rows[0].expires_at,
    }
  } catch (err) {
    if (own) await client.query('ROLLBACK')
    throw err
  } finally {
    if (own) client.release()
  }
}

/**
 * Atomically validate + consume a token. Returns the bound user on success, or
 * null for any invalid/expired/used/unknown token (callers surface a single
 * generic error so validity can't be probed).
 */
export async function consumeToken(
  rawToken: string,
): Promise<{ userId: string; orgId: string; purpose: TokenPurpose; email: string } | null> {
  if (!rawToken || rawToken.length < 20) return null
  const tokenHash = hashToken(rawToken)
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Lock the row; only unused + unexpired tokens qualify.
    const res = await client.query<{
      id: string
      user_id: string
      organization_id: string
      purpose: TokenPurpose
    }>(
      `SELECT id, user_id, organization_id, purpose
         FROM password_setup_tokens
        WHERE token_hash = $1 AND used_at IS NULL AND expires_at > NOW()
        FOR UPDATE`,
      [tokenHash],
    )
    if (res.rows.length === 0) {
      await client.query('ROLLBACK')
      return null
    }
    const row = res.rows[0]
    await client.query(`UPDATE password_setup_tokens SET used_at = NOW() WHERE id = $1`, [row.id])
    const userRes = await client.query<{ email: string }>(
      `SELECT email FROM accounts WHERE id = $1 AND organization_id = $2 AND status <> 'deleted'`,
      [row.user_id, row.organization_id],
    )
    await client.query('COMMIT')
    if (userRes.rows.length === 0) return null
    return {
      userId: row.user_id,
      orgId: row.organization_id,
      purpose: row.purpose,
      email: userRes.rows[0].email,
    }
  } catch (err) {
    await client.query('ROLLBACK')
    throw err
  } finally {
    client.release()
  }
}

/** Peek at a token's validity for the set-password PAGE (does not consume).
 * Returns the purpose + email for display, or null. */
export async function peekToken(
  rawToken: string,
): Promise<{ purpose: TokenPurpose; email: string } | null> {
  if (!rawToken || rawToken.length < 20) return null
  const res = await pool.query<{ purpose: TokenPurpose; email: string }>(
    `SELECT t.purpose, u.email
       FROM password_setup_tokens t
       JOIN accounts u ON u.id = t.user_id AND u.status <> 'deleted'
      WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > NOW()`,
    [hashToken(rawToken)],
  )
  return res.rows[0] ?? null
}
