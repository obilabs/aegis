/**
 * Training & Quizzes report: who owes a quiz, who took it, how they did.
 *
 * Only attempts on the CURRENT version of a quiz count (assessment_hash, kb-quiz
 * D38): editing the questions means people take it again. "Owes" comes from
 * kb_article_owes() (policy-audience), the same rule My Hub uses.
 */

export type PersonStatus = 'passed' | 'not_passed' | 'retake' | 'not_started'

export interface PersonAttempts {
  /** Best score on the current version, or null when not attempted. */
  best_score_current: number | null
  passed_current: boolean
  /** Passed some version, possibly an older one. */
  passed_any: boolean
}

export function personStatus(p: PersonAttempts): PersonStatus {
  if (p.passed_current) return 'passed'
  if (p.best_score_current !== null) return 'not_passed'
  if (p.passed_any) return 'retake'
  return 'not_started'
}

export const STATUS_LABEL: Record<PersonStatus, string> = {
  passed: 'Passed',
  not_passed: 'Not passed yet',
  retake: 'Needs retake (quiz changed)',
  not_started: 'Not started',
}

/** One decimal place, as a percentage of `whole`; 0 when there is no whole. */
export function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0
}

export interface QuizTotals {
  assigned: number
  /** Assigned people with an attempt on the current version, pass or not. */
  completed: number
  passed: number
  /** Sum and count of best current-version scores, for averaging across quizzes. */
  score_sum: number
  score_count: number
}

export function summarize(rows: QuizTotals[]) {
  const t = rows.reduce(
    (a, r) => ({
      assigned: a.assigned + r.assigned,
      completed: a.completed + r.completed,
      passed: a.passed + r.passed,
      score_sum: a.score_sum + r.score_sum,
      score_count: a.score_count + r.score_count,
    }),
    { assigned: 0, completed: 0, passed: 0, score_sum: 0, score_count: 0 },
  )
  return {
    total_assigned: t.assigned,
    total_completed: t.completed,
    total_passed: t.passed,
    completion_rate: percent(t.completed, t.assigned),
    overall_pass_rate: percent(t.passed, t.assigned),
    // Every person's best score counts once, whichever quiz it was on.
    avg_score: t.score_count > 0 ? Math.round((t.score_sum / t.score_count) * 10) / 10 : null,
  }
}

/** "4 min 05 s" style, or null when nothing was recorded. */
export function formatDuration(seconds: number | null | undefined): string | null {
  if (!seconds || seconds <= 0) return null
  const m = Math.floor(seconds / 60)
  const s = Math.round(seconds % 60)
  return m > 0 ? `${m} min ${String(s).padStart(2, '0')} s` : `${s} s`
}
