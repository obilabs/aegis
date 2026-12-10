/**
 * Turns Aegis paths in an AI answer into links, and nothing else.
 *
 * The AI writes paths such as /portal/tickets/new; the browser supplies the
 * domain, so a link works on any install. Only paths that are pages we know
 * become links: a fixed list, a ticket number, and the knowledge base articles
 * the answer cited. Anything else, including any full web address, stays plain
 * text, so a made-up link can never become a working one.
 */

export type AnswerPart =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string }

const FIXED = new Set(['/portal/tickets', '/portal/tickets/new', '/portal/kb', '/portal/kb/new'])
const TICKET = /^\/portal\/tickets\/[0-9a-f-]{1,36}$/i

// A markdown link to a path, or a bare path starting at a word boundary.
const PATTERN = /\[([^\]\n]{1,200})\]\((\/portal\/[^)\s]*)\)|(?<![\w/:.])(\/portal\/[A-Za-z0-9/_-]*[A-Za-z0-9_-])/g

export function isKnownPath(path: string, cited: readonly string[] = []): boolean {
  const p = path.replace(/\/+$/, '') || path
  return FIXED.has(p) || TICKET.test(p) || cited.includes(p)
}

export function splitAnswer(answer: string, cited: readonly string[] = []): AnswerPart[] {
  const parts: AnswerPart[] = []
  let last = 0
  const push = (text: string) => {
    if (!text) return
    const prev = parts[parts.length - 1]
    if (prev?.kind === 'text') prev.text += text
    else parts.push({ kind: 'text', text })
  }
  for (const m of answer.matchAll(PATTERN)) {
    const index = m.index ?? 0
    push(answer.slice(last, index))
    const label = m[1]
    const path = m[2] ?? m[3]
    if (isKnownPath(path, cited)) parts.push({ kind: 'link', text: label ?? path, href: path.replace(/\/+$/, '') || path })
    else push(m[0])
    last = index + m[0].length
  }
  push(answer.slice(last))
  return parts
}
