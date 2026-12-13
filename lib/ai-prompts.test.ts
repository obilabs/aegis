import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  AI_PROMPTS, AI_PROMPT_KEYS, CHAT_ESCALATION_FORMAT, KB_ARTICLE_FORMAT, MAX_PROMPT_LENGTH,
  TRIAGE_FORMAT, isAiPromptKey, withFixed,
} from './ai-prompts'
import { getDraftReplyPrompt, type TicketDraftContext } from './draft-reply-prompts'

const ROOT = path.resolve(__dirname, '..')

function sources(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) { if (e.name !== 'node_modules') sources(full, out) }
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(full)
  }
  return out
}
const CODE = [...sources(path.join(ROOT, 'app')), ...sources(path.join(ROOT, 'lib'))]
const rel = (f: string) => path.relative(ROOT, f).split(path.sep).join('/')

describe('AI prompt registry', () => {
  it('describes every prompt fully, within the length limit', () => {
    for (const key of AI_PROMPT_KEYS) {
      const d = AI_PROMPTS[key]
      expect(d.key).toBe(key)
      expect(d.name.trim()).not.toBe('')
      expect(d.usedBy.trim()).not.toBe('')
      expect(d.fixed.trim()).not.toBe('')
      expect(d.defaultInstructions.trim().length).toBeGreaterThan(20)
      expect(d.defaultInstructions.length).toBeLessThanOrEqual(MAX_PROMPT_LENGTH)
    }
    expect(isAiPromptKey('support_chat')).toBe(true)
    expect(isAiPromptKey('constructor')).toBe(false)
  })

  it('keeps the answer formats Aegis parses out of the editable text', () => {
    for (const key of AI_PROMPT_KEYS) {
      const text = AI_PROMPTS[key].defaultInstructions
      expect(text, key).not.toMatch(/Return ONLY|Respond in JSON|"action_state"|"subject":/)
    }
    expect(TRIAGE_FORMAT).toContain('"action_state"')
    expect(CHAT_ESCALATION_FORMAT).toContain('"priority_suggestion"')
    expect(KB_ARTICLE_FORMAT).toContain('"tags"')
  })

  it('adds the fixed part after whatever the organization wrote', () => {
    const p = withFixed('  Be brief.  ', TRIAGE_FORMAT)
    expect(p.startsWith('Be brief.')).toBe(true)
    expect(p.endsWith(TRIAGE_FORMAT)).toBe(true)
  })

  it('builds a draft reply from the given instructions and still asks for HTML', () => {
    const ctx: TicketDraftContext = {
      ticketNumber: 'T-1', subject: 'VPN', description: 'drops', priority: 'low', status: 'Open',
      category: null, typeName: null, contactName: 'Ada', contactEmail: null, companyName: null,
      assignedName: null, scheduledFor: null, actionDateType: null, isActionable: true, replies: [],
    }
    const out = getDraftReplyPrompt('acknowledge', ctx, 'strict', '', 'Write like a pirate.')
    expect(out.startsWith('Write like a pirate.')).toBe(true)
    expect(out).toContain('Output valid HTML')
    expect(out).not.toContain(AI_PROMPTS.draft_reply.defaultInstructions)
  })
})

describe('one home for AI prompts', () => {
  it('has each default text only in lib/ai-prompts.ts', () => {
    for (const key of AI_PROMPT_KEYS) {
      const firstLine = AI_PROMPTS[key].defaultInstructions.split('\n')[0]
      const copies = CODE.filter((f) => rel(f) !== 'lib/ai-prompts.ts' && fs.readFileSync(f, 'utf8').includes(firstLine))
      expect(copies.map(rel), `a copy of the ${key} default`).toEqual([])
    }
    // Reads every source file once per prompt: slower than vitest's 5 s
    // default on a slow disk, so it gets its own limit.
  }, 60_000)

  it('no longer reads the old prompt settings (migration 106 replaced them)', () => {
    const offenders = CODE.filter((f) => /\bsystem_prompt\b|ai_system_prompt/.test(fs.readFileSync(f, 'utf8')))
    expect(offenders.map(rel)).toEqual([])
  })
})
