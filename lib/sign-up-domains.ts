/**
 * The sign-up page's side of core's domain rules (client-safe, no database):
 * which Google-served domain an email belongs to, so the page can send the
 * person to Google instead of showing a password form that would be refused.
 */
/** The Google-served domain an email belongs to (the domain or a subdomain of it), if any. */
export function googleDomainFor(email: string, googleDomains: string[] | undefined): string | null {
  const domain = email.trim().toLowerCase().split('@')[1]
  if (!domain || !googleDomains) return null
  return googleDomains.find(d => domain === d || domain.endsWith(`.${d}`)) ?? null
}
