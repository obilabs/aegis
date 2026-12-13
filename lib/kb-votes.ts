/**
 * "Was this article helpful?" inside the portal: one vote per signed-in person
 * per article, which they can change. The author does not vote on their own
 * article. Anonymous public-KB votes are separate (app/api/v1/kb/public/...).
 */

export type Vote = boolean | null // true = helpful, false = not helpful, null = none

/** Why a person may not vote on an article, or null when they may. */
export function voteRefusal(authorId: string | null | undefined, userId: string): string | null {
  if (authorId && authorId === userId) return 'You wrote this article, so your vote is not counted.'
  return null
}

/**
 * How kb_articles.helpful_count / not_helpful_count move when a person's vote
 * goes from `previous` to `next`.
 */
export function countDelta(previous: Vote, next: boolean): { helpful: number; notHelpful: number } {
  let helpful = 0
  let notHelpful = 0
  if (previous === next) return { helpful, notHelpful }
  if (previous === true) helpful -= 1
  if (previous === false) notHelpful -= 1
  if (next) helpful += 1
  else notHelpful += 1
  return { helpful, notHelpful }
}
