/**
 * Where passkeys are bound. A passkey only works on the site name it was
 * created for, so both values come from the address people sign in at
 * (BETTER_AUTH_URL), with explicit overrides for installs reached through a
 * different name than the one Aegis is configured with.
 */
type Env = Record<string, string | undefined>

const FALLBACK = 'http://localhost:3000'

function base(env: Env): URL | null {
  try {
    return new URL(env.BETTER_AUTH_URL?.trim() || FALLBACK)
  } catch {
    return null
  }
}

/** The site name a passkey belongs to: the host, without scheme or port. */
export function passkeyRpId(env: Env = process.env): string {
  const explicit = env.PASSKEY_RP_ID?.trim()
  if (explicit) return explicit
  return base(env)?.hostname || 'localhost'
}

/** The origin browsers sign in from: scheme, host and port. */
export function passkeyOrigin(env: Env = process.env): string {
  const explicit = env.PASSKEY_ORIGIN?.trim()
  if (explicit) return explicit.replace(/\/+$/, '')
  return base(env)?.origin || FALLBACK
}
