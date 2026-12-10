import { describe, expect, it } from 'vitest'
import { formatDuration, percent, personStatus, summarize } from './training-report'

describe('training report', () => {
  it('names each person by their attempts on the current quiz version', () => {
    expect(personStatus({ best_score_current: 90, passed_current: true, passed_any: true })).toBe('passed')
    expect(personStatus({ best_score_current: 40, passed_current: false, passed_any: false })).toBe('not_passed')
    // Passed before the quiz was edited, not taken since.
    expect(personStatus({ best_score_current: null, passed_current: false, passed_any: true })).toBe('retake')
    expect(personStatus({ best_score_current: null, passed_current: false, passed_any: false })).toBe('not_started')
  })

  it('works out completion, pass rate and average across quizzes', () => {
    const s = summarize([
      { assigned: 4, completed: 3, passed: 2, score_sum: 240, score_count: 3 },
      { assigned: 2, completed: 1, passed: 1, score_sum: 100, score_count: 1 },
    ])
    expect(s).toEqual({
      total_assigned: 6, total_completed: 4, total_passed: 3,
      completion_rate: 66.7, overall_pass_rate: 50, avg_score: 85,
    })
  })

  it('reports no average, and zero rates, when nobody is assigned or has taken a quiz', () => {
    expect(summarize([])).toMatchObject({ completion_rate: 0, overall_pass_rate: 0, avg_score: null })
    expect(percent(3, 0)).toBe(0)
  })

  it('formats time spent', () => {
    expect(formatDuration(245)).toBe('4 min 05 s')
    expect(formatDuration(42)).toBe('42 s')
    expect(formatDuration(0)).toBeNull()
  })
})
