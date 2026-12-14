/**
 * Path-prefix restriction by API key type (audit C4).
 *
 * A key type listed here may ONLY authenticate requests whose path starts with
 * the given prefix. An `mtp_pairing` key is issued for one specific MTP
 * integration and must be confined to the MTP surface — otherwise a pairing
 * key carrying the default `tickets:read` would authenticate e.g.
 * `GET /api/v1/tickets` (full, unredacted ticket bodies + requester emails)
 * like any other bearer, defeating the headlines-only privacy boundary the
 * MTP endpoints enforce per-endpoint.
 *
 * Key types not listed have no path restriction. Enforcement lives in
 * `validateApiRequest` (lib/api-auth.ts) — the single point every bearer flow
 * passes through — so the restriction can't be bypassed by how a route wires
 * its auth. This module is kept dependency-free so the rule is unit-testable.
 */

export const KEY_TYPE_PATH_PREFIX: Record<string, string> = {
  mtp_pairing: '/api/v1/mtp/',
}

/**
 * Path prefixes reserved for one key type: no other key type may use them.
 * The MTP endpoints act for a paired MTP (pairing key, actor headers), so a
 * personal, service or vendor key holding the scope is still refused there.
 */
export const PATH_PREFIX_KEY_TYPE: Record<string, string> = {
  '/api/v1/mtp/': 'mtp_pairing',
}

/**
 * Returns false iff `keyType` is path-restricted and `pathname` falls outside
 * its allowed prefix, or `pathname` is reserved for another key type.
 * Otherwise (unrestricted key types, unknown/undefined) true.
 */
export function keyTypeAllowedOnPath(
  keyType: string | undefined,
  pathname: string,
): boolean {
  for (const [reserved, owner] of Object.entries(PATH_PREFIX_KEY_TYPE)) {
    if (pathname.startsWith(reserved) && keyType !== owner) return false
  }
  const prefix = keyType ? KEY_TYPE_PATH_PREFIX[keyType] : undefined
  if (!prefix) return true
  return pathname.startsWith(prefix)
}

/**
 * v1 paths a browser session may not use at all, whatever its role: the MTP
 * endpoints act for a paired MTP (pairing key, actor headers), not a person.
 */
export const SESSION_REFUSED_PATH_PREFIXES: readonly string[] = ['/api/v1/mtp/']

export function sessionAllowedOnPath(pathname: string): boolean {
  return !SESSION_REFUSED_PATH_PREFIXES.some(prefix => pathname.startsWith(prefix))
}
