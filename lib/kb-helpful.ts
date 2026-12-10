/**
 * The "Helpful" line for an article: a real percentage from real votes, or an
 * honest "No votes yet". Never a bare "%".
 */
export function helpfulText(helpful: number | null | undefined, notHelpful: number | null | undefined): string {
  const yes = Math.max(0, Number(helpful) || 0)
  const no = Math.max(0, Number(notHelpful) || 0)
  const total = yes + no
  if (total === 0) return 'No votes yet'
  return `${Math.round((yes / total) * 100)}% of ${total} ${total === 1 ? 'vote' : 'votes'}`
}
