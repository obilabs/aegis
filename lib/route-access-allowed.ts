/**
 * API handlers that call no access guard, each with the reason. Read by
 * lib/route-guards.test.ts (every other handler must call a guard) and
 * lib/v1-session-access.test.ts (these may answer a member session). Keys are
 * "<path under app/api> METHOD". Each v1 entry is a public or own-rows entry
 * in lib/access-matrix.ts, which says who may call it (lib/access-matrix.test.ts).
 */
export const ALLOWED: Readonly<Record<string, string>> = {
  // ---- public by design ----
  'auth/[...all] GET': 'Better Auth handler; enforces its own session rules; refuses the retired /admin/* paths',
  'auth/[...all] POST': 'Better Auth handler; enforces its own session rules; refuses the retired /admin/* paths',
  'v1/auth/set-password POST': 'one-time set-password token is the credential',
  'v1/auth/signup-status GET': 'login page: whether self-registration is open',
  'v1/files/public/[...key] GET': 'public images embedded in public KB articles (public/ prefix only)',
  'v1/health GET': 'container healthcheck',
  'v1/kb/public GET': 'public knowledge base',
  'v1/kb/images/[id] GET': 'knowledge base images; served only to a viewer who may read an article that shows the image (kb-visibility)',
  'v1/kb/public/article/[slug]/feedback POST': 'anonymous "was this helpful" on public articles; rate limited',
  'v1/kb/public/search GET': 'public knowledge base search',
  'v1/openapi GET': 'API description, no data',
  'v1/setup/status GET': 'first-run state, no data',
  'v1/setup/templates GET': 'first-run wizard presets, no instance data',
  'v1/mtp/handshake POST': 'pairing-key handshake; key + pairing window are the credential',

  // ---- any signed-in user; rows limited to the caller ----
  'v1/ai/chat/suggestions GET': "prompt suggestions from the caller's own tickets and public articles",
  'v1/features GET': 'feature flag states, used to render navigation',
  'v1/ai/disclaimer GET': 'static disclaimer text',
  'v1/assets/mine GET': "assets assigned to the caller's own contact",
  'v1/banners GET': "banners for the caller; dismissals stored on the caller's user row",
  'v1/catalog GET': 'service catalog items anyone may request',
  'v1/catalog/[slug] GET': 'service catalog item anyone may request',
  'v1/categories GET': 'ticket categories for the new-ticket form',
  'v1/categories/[id]/template GET': 'description template for the new-ticket form',
  'v1/dashboard/my-hardware GET': "caller's own hardware",
  'v1/dashboard/my-software GET': "caller's own software",
  'v1/dashboard/my-tickets GET': "caller's own tickets",
  'v1/dashboard/policy-progress GET': "caller's own policy acknowledgments",
  'v1/dashboard/preference GET': "caller's own dashboard preference",
  'v1/dashboard/preference POST': "caller's own dashboard preference",
  'v1/dashboard/training-progress GET': "caller's own training progress",
  'v1/documents/templates GET': 'document templates',
  'v1/kb/[slug]/acknowledge POST': 'caller acknowledges a policy for themselves',
  'v1/kb/[slug]/acknowledgment-status GET': "caller's own acknowledgment",
  'v1/kb/[slug]/complete-training POST': 'caller records their own training completion',
  'v1/kb/[slug]/feedback GET': "caller's own vote on an article they may read",
  'v1/kb/[slug]/feedback POST': 'caller casts their own vote on an article they may read',
  'v1/kb/[slug]/training-status GET': "caller's own training status",
  'v1/me/api-keys GET': "caller's own personal API keys",
  'v1/me/api-keys POST': 'issues a personal key capped to the caller (userMaxScopes)',
  'v1/me/api-keys/[id] DELETE': "revokes the caller's own key (owner in WHERE)",
  'v1/media GET': 'public image library (files are public by design)',
  'v1/my-tasks GET': 'ticket tasks assigned to the caller',
  'v1/notes GET': "caller's own quick notes",
  'v1/notes POST': "caller's own quick notes",
  'v1/notes/[id] DELETE': "caller's own quick notes (owner in WHERE)",
  'v1/notes/[id] PATCH': "caller's own quick notes (owner in WHERE)",
  'v1/policies/[id] POST': 'caller acknowledges a policy for themselves',
  'v1/tasks GET': "caller's own personal tasks",
  'v1/tasks POST': "caller's own personal tasks",
  'v1/tasks/[id] DELETE': "caller's own personal tasks (owner in WHERE)",
  'v1/tasks/[id] PATCH': "caller's own personal tasks (owner in WHERE)",
  'v1/settings/telemetry/consent-banner GET': 'returns only whether to show the consent banner',
  'v1/ticket-statuses GET': 'status names and colours',
  'v1/support/conversations DELETE': "caller's own support conversations (owner in WHERE)",
  'v1/support/conversations GET': "caller's own support conversations",
  'v1/support/conversations/[id]/messages GET': "caller's own conversation (owner checked)",
}

