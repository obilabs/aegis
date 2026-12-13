/**
 * The parts of the support assistant's prompt that Aegis always adds: who is
 * asking, and the response mode. The editable instructions (and our default
 * for them) are in lib/ai-prompts.ts.
 */

import type { AccessContext } from '@/lib/access-context'
import { hasPermission as grants, type AegisPermission } from '@obilabs/core'
import type { TicketAccess } from '@/lib/permissions'
import { SUPPORT_CHAT_GUARDRAILS } from '@/lib/ai-prompts'

/**
 * Generate a context block describing the user's role and permissions.
 * Injected into the system prompt so the AI tailors guidance to what
 * this user can actually do (distinct from getSecurityContextMessage,
 * which restricts data access).
 */
export function getUserContextBlock(
  ac: AccessContext,
  permissions: AegisPermission[],
  ticketAccess: TicketAccess,
): string {
  const can = (p: AegisPermission) => grants(permissions, p)
  if (ac.crossOrg) {
    return `
## User Context
You are helping an **external service provider** with scoped access to this organization.
Their access is limited to the scope granted by the organization. Guide them within that scope.${
      ac.depth === 'admin' || ac.depth === 'technician'
        ? '\nThey work this organization\'s tickets themselves, so do not tell them to submit a support ticket.'
        : ''
    }`
  }

  switch (ac.depth) {
    case 'admin': {
      const lines = [
        '## User Context',
        'You are helping an **IT administrator** with full system access.',
        'They can manage tickets directly — do not suggest "create a support ticket" for things they can do themselves.',
        '',
        'What this user can do:',
        '- View and manage all tickets (assign, prioritize, escalate, close) at /portal/tickets',
        '- Create and manage KB articles at /portal/kb',
        '- Manage assets and credentials at /portal/assets',
      ]
      if (can('settings:write'))
        lines.push('- Configure organization settings at /portal/settings')
      if (can('accounts:write'))
        lines.push('- Manage users and roles')
      if (can('reports:read'))
        lines.push('- View reports and analytics at /portal/reports')
      if (can('tickets:write'))
        lines.push('- Triage incoming tickets (assign, categorize, set priority)')
      if (can('tickets:delete'))
        lines.push('- Perform bulk operations on tickets')
      lines.push('')
      lines.push('Guide them to the relevant feature or page rather than suggesting they submit a ticket.')
      return '\n' + lines.join('\n')
    }

    case 'technician': {
      const scope = ticketAccess === 'all' ? 'all tickets in the organization'
        : ticketAccess === 'team' ? 'tickets assigned to them or their team'
        : 'their own tickets'
      const lines = [
        '## User Context',
        `You are helping an **IT technician** who can access ${scope}.`,
        '',
        'What this user can do:',
        '- View and work on tickets at /portal/tickets',
        '- Manage assets at /portal/assets',
        '- Access internal and public KB articles at /portal/kb',
      ]
      if (ticketAccess === 'all')
        lines.push('- Triage incoming tickets (assign, categorize, set priority)')
      if (ticketAccess === 'all')
        lines.push('- Perform bulk operations on tickets')
      if (can('reports:read'))
        lines.push('- View reports at /portal/reports')
      lines.push('')
      lines.push('Offer operational guidance. They handle tickets directly — do not suggest they "submit a ticket" for issues they can resolve.')
      return '\n' + lines.join('\n')
    }

    case 'end_user':
    default:
      return `
## User Context
You are helping an **end user**. They can view their own tickets at /portal/tickets, search the public Knowledge Base at /portal/kb, and create new support tickets at /portal/tickets/new.
When they need hands-on help beyond what the KB covers, guide them to create a support ticket.`
  }
}

/**
 * Get the strictness prompt block based on the organization's response mode.
 * Appended to the system prompt after the security context.
 *
 * The fallback behavior when no KB article matches must differ by role:
 * - End users: suggest creating a support ticket
 * - Staff (admin/technician): they ARE the ones who handle tickets, so
 *   suggesting they create one creates a loop. Direct them to create a KB
 *   article or investigate directly.
 */
export function getStrictnessPrompt(
  mode: 'strict' | 'balanced' | 'open',
  ac: AccessContext = { depth: 'end_user', crossOrg: false },
): string {
  // An outside provider working at technician or admin depth works the tickets too.
  const isStaff = ac.depth === 'admin' || ac.depth === 'technician'

  switch (mode) {
    case 'strict': {
      const fallback = isStaff
        ? `If no relevant KB article is available, say: "I don't have a Knowledge Base article covering this specifically." Then suggest the user can create a new KB article at /portal/kb/new, investigate the relevant tickets or assets directly, or escalate within the team. Do NOT tell staff to submit a support ticket — they are the support team.`
        : `If no relevant KB article is available, say: "I don't have a Knowledge Base article covering this. Let me help you create a support ticket." Then guide the user to /portal/tickets/new.`
      return `
## Response Mode: STRICT

- ONLY answer questions using the KB articles provided in your context. Do not use any outside knowledge.
- ${fallback}
- Never improvise, guess, or provide general advice. If the KB does not cover it, escalate.
- When answering from KB, always cite the article by exact title.`
    }

    case 'balanced': {
      const followUp = isStaff
        ? `After providing general advice, suggest the user document this in the KB or investigate directly. Do NOT suggest they create a support ticket — they are the support team.`
        : `After providing general advice, suggest the user create a support ticket if the issue needs hands-on help.`
      return `
## Response Mode: BALANCED

- Prefer KB articles when available. Always cite them by title and link.
- If no KB article matches but you have relevant general knowledge, you may provide it — but clearly label it: "Note: This is general guidance, not from our Knowledge Base."
- ${followUp}
- Never present general knowledge as if it came from a KB article.`
    }

    case 'open':
      return `
## Response Mode: OPEN

- Use all available knowledge to help the user, including general IT expertise.
- When KB articles are relevant, cite them by title and link for the user's reference.
- You are not restricted to KB-only answers, but always prioritize KB content when it exists.
- Still follow all security context restrictions — response mode does not override data access rules.`
  }
}

/**
 * Generate a conversation title from the first message
 */
export function generateTitlePrompt(message: string): string {
  return `Generate a very short title (3-5 words max) for a support conversation that starts with this message. Return only the title, no quotes or punctuation at the end.

Message: "${message.slice(0, 200)}"`
}

/**
 * The support chat's system prompt before the knowledge base context:
 * instructions, then who is asking, then the data access rules, then the
 * response mode. The chat route and the prompt evals both build it here, so
 * the evals test exactly what the AI is sent.
 */
export function buildSupportCorePrompt(opts: {
  instructions: string
  accessContext: AccessContext
  permissions: AegisPermission[]
  ticketAccess: TicketAccess
  responseMode: 'strict' | 'balanced' | 'open'
  /** getSecurityContextMessage(accessContext) from lib/ai-chat-security.ts */
  securityContext: string
}): string {
  const userContext = getUserContextBlock(opts.accessContext, opts.permissions, opts.ticketAccess)
  const strictnessPrompt = getStrictnessPrompt(opts.responseMode, opts.accessContext)
  return opts.instructions + '\n' + userContext + '\n' + opts.securityContext + '\n' + strictnessPrompt +
    '\n\n' + SUPPORT_CHAT_GUARDRAILS
}
