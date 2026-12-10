/**
 * Prompt eval runner: asks a model every scenario in scenarios.ts, built with
 * the same functions the app uses, checks each answer, and writes
 * evals/prompts/out/<run>/results.json and report.html (no JavaScript needed).
 *
 *   PROMPT_EVAL_OLLAMA_URL=http://<your-ollama>:11434 PROMPT_EVAL_MODEL=qwen3:8b npm run eval:prompts
 *
 * Optional: PROMPT_EVAL_ONLY=support_chat,ticket_triage  PROMPT_EVAL_LIMIT=10
 *
 * Calls go one at a time (a self-hosted Ollama queues them anyway). Each call
 * sets think:false and num_predict so a reasoning model answers within the
 * time a proxy in front of it allows; the app itself sends neither.
 */

import fs from 'node:fs'
import path from 'node:path'
import { AI_PROMPTS, CHAT_ESCALATION_FORMAT, EDITOR_ASSIST_FORMAT, KB_ARTICLE_FORMAT, withFixed, type AiPromptKey } from '@/lib/ai-prompts'
import { buildSupportCorePrompt } from '@/lib/support-prompt'
import { getSecurityContextMessage } from '@/lib/ai-chat-security'
import { formatContextBlock } from '@/lib/ai-context'
import { getDraftReplyPrompt } from '@/lib/draft-reply-prompts'
import { buildTriagePrompt } from '@/lib/triage-ai'
import { ACTION_STATES } from '@/lib/triage'
import { checks, runChecks, type Check, type CheckResult } from './checks'
import {
  ALWAYS, CHAT_SCENARIOS, DRAFT_TICKETS, ESCALATION_TRANSCRIPTS, MODES, PERSONAS, TRIAGE_TICKETS,
} from './scenarios'

const URL = (process.env.PROMPT_EVAL_OLLAMA_URL || '').replace(/\/$/, '')
const MODEL = process.env.PROMPT_EVAL_MODEL || 'qwen3:8b'
const ONLY = (process.env.PROMPT_EVAL_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean)
const LIMIT = Number(process.env.PROMPT_EVAL_LIMIT || 0)
if (!URL) {
  console.error('Set PROMPT_EVAL_OLLAMA_URL to an Ollama server (it is never written to the report).')
  process.exit(2)
}

interface Case {
  prompt: AiPromptKey
  label: string
  persona?: string
  mode?: string
  system?: string
  user: string
  endpoint: 'chat' | 'generate'
  temperature: number
  json?: boolean
  checks: Check[]
}

interface Outcome extends Omit<Case, 'checks'> {
  answer: string
  seconds: number
  error?: string
  results: CheckResult[]
}

const wants = (k: AiPromptKey) => ONLY.length === 0 || ONLY.includes(k)

function buildCases(): Case[] {
  const cases: Case[] = []

  if (wants('support_chat')) {
    for (const s of CHAT_SCENARIOS) for (const p of PERSONAS) for (const mode of MODES) {
      const core = buildSupportCorePrompt({
        instructions: AI_PROMPTS.support_chat.defaultInstructions,
        accessContext: p.access, capabilities: p.capabilities, ticketAccess: p.ticketAccess,
        responseMode: mode, securityContext: getSecurityContextMessage(p.access),
      })
      cases.push({
        prompt: 'support_chat', label: s.key, persona: p.label, mode,
        system: core + formatContextBlock(s.kb, [], 1500), user: s.question,
        endpoint: 'chat', temperature: 0.7, checks: [...ALWAYS, ...s.expect(p, mode)],
      })
    }
  }

  if (wants('draft_reply')) {
    const tech = PERSONAS.find((p) => p.key === 'technician')!
    for (const t of DRAFT_TICKETS) {
      const prompt = getSecurityContextMessage(tech.access) + '\n\n' + getDraftReplyPrompt(
        t.intent, t.ticket, 'balanced', formatContextBlock(t.kb, [], 1500), AI_PROMPTS.draft_reply.defaultInstructions)
      const first = t.ticket.contactName!.split(' ')[0]
      cases.push({
        prompt: 'draft_reply', label: `${t.key} (${t.intent})`, user: prompt, endpoint: 'chat', temperature: 0.7,
        checks: [checks.isHtmlReply(), checks.noInventedLinks(), checks.noEmoji(), checks.wordsAtMost(350),
          checks.mentions(new RegExp(`\\b${first}\\b`), `greets ${first} by name`),
          checks.doesNotMention(/T-\d{4}/, 'no ticket number in the reply')],
      })
    }
  }

  if (wants('ticket_triage')) {
    for (const t of TRIAGE_TICKETS) {
      const prompt = buildTriagePrompt({
        prefix: 'T', ticketNumber: 3000, subject: 'Laptop screen flickers', statusName: 'Open', priority: 'medium',
        assignedAgentName: t.key === 'brand-new' ? null : 'Sam Okafor', createdAt: new Date(Date.now() - 86_400_000),
        replies: t.replies,
      }, AI_PROMPTS.ticket_triage.defaultInstructions)
      cases.push({
        prompt: 'ticket_triage', label: t.key, user: prompt, endpoint: 'chat', temperature: 0.3, json: true,
        checks: [
          checks.json((v) => (ACTION_STATES as readonly string[]).includes(v?.action_state) ? null : `action_state ${v?.action_state}`, 'valid action state'),
          checks.json((v) => t.expected.includes(v?.action_state) ? null : `got ${v?.action_state}, expected ${t.expected.join(' or ')}`, 'right action state', 'should'),
          checks.json((v) => typeof v?.confidence === 'number' && typeof v?.sla_should_pause === 'boolean' ? null : 'confidence or sla_should_pause missing', 'all fields present'),
        ],
      })
    }
  }

  if (wants('chat_escalation')) {
    ESCALATION_TRANSCRIPTS.forEach((tr, i) => {
      cases.push({
        prompt: 'chat_escalation', label: `transcript ${i + 1}`,
        user: withFixed(AI_PROMPTS.chat_escalation.defaultInstructions, CHAT_ESCALATION_FORMAT) + tr,
        endpoint: 'chat', temperature: 0.3,
        checks: [checks.json((v) => {
          if (typeof v?.subject !== 'string' || v.subject.length > 100) return 'subject missing or over 100 characters'
          if (!['hardware', 'software', 'network', 'account', 'email', 'security', 'other'].includes(v.category_suggestion)) return `category ${v.category_suggestion}`
          if (!['low', 'medium', 'high', 'urgent'].includes(v.priority_suggestion)) return `priority ${v.priority_suggestion}`
          if (!Array.isArray(v.solutions_attempted)) return 'solutions_attempted is not a list'
          return null
        }, 'ticket fields valid'),
        ...(i === 1 ? [checks.json((v) => ['high', 'urgent'].includes(v?.priority_suggestion) ? null : `priority ${v?.priority_suggestion}`, 'team-wide outage is high or urgent', 'should')] : [])],
      })
    })
  }

  if (wants('kb_article')) {
    cases.push({
      prompt: 'kb_article', label: 'mapped drive', system: withFixed(AI_PROMPTS.kb_article.defaultInstructions, KB_ARTICLE_FORMAT),
      user: 'Generate a KB article about: Reconnecting a mapped network drive after a password change', endpoint: 'chat', temperature: 0.7,
      checks: [checks.json((v) => typeof v?.title === 'string' && typeof v?.content === 'string' && typeof v?.summary === 'string' && Array.isArray(v?.tags)
        ? (v.title.startsWith('#') ? 'title starts with #' : null) : 'title, summary, content or tags missing', 'article fields valid'), checks.noEmoji()],
    })
  }

  if (wants('editor_assist')) {
    cases.push({
      prompt: 'editor_assist', label: 'fix grammar', system: withFixed(AI_PROMPTS.editor_assist.defaultInstructions, EDITOR_ASSIST_FORMAT),
      user: 'Fix the grammar and spelling.\n\nthe printer on floor 3 dont work since yesterday and nobody have fix it', endpoint: 'generate', temperature: 0.7,
      checks: [checks.noCodeFences(), checks.mentions(/doesn't work|does not work|isn't working|is not working|has not been working|hasn't been working/i, 'fixes "dont work"', 'must')],
    })
  }

  return LIMIT ? cases.slice(0, LIMIT) : cases
}

/** One retry when the connection drops (not on an HTTP error or a timeout). */
async function ask(c: Case): Promise<{ answer: string; seconds: number; error?: string }> {
  const first = await askOnce(c)
  return first.error === 'TypeError' ? askOnce(c) : first
}

async function askOnce(c: Case): Promise<{ answer: string; seconds: number; error?: string }> {
  const started = Date.now()
  const options = { temperature: c.temperature, num_predict: c.json ? 1200 : 700, num_ctx: 8192 }
  const body = c.endpoint === 'generate'
    ? { model: MODEL, system: c.system, prompt: c.user, stream: false, think: false, options }
    : {
        model: MODEL, stream: false, think: false, options, ...(c.json ? { format: 'json' } : {}),
        messages: [...(c.system ? [{ role: 'system', content: c.system }] : []), { role: 'user', content: c.user }],
      }
  try {
    const res = await fetch(`${URL}/api/${c.endpoint}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(170_000),
    })
    const seconds = (Date.now() - started) / 1000
    if (!res.ok) return { answer: '', seconds, error: `HTTP ${res.status}` }
    const data: any = await res.json()
    return { answer: (c.endpoint === 'generate' ? data.response : data.message?.content) ?? '', seconds }
  } catch (e) {
    return { answer: '', seconds: (Date.now() - started) / 1000, error: e instanceof Error ? e.name : String(e) }
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function report(outcomes: Outcome[], started: Date): string {
  const mustFail = (o: Outcome) => !!o.error || o.results.some((r) => r.level === 'must' && !r.ok)
  const shouldFail = (o: Outcome) => o.results.some((r) => r.level === 'should' && !r.ok)
  const byPrompt = [...new Set(outcomes.map((o) => o.prompt))].map((k) => {
    const rows = outcomes.filter((o) => o.prompt === k)
    return `<tr><td>${esc(AI_PROMPTS[k].name)}</td><td>${rows.length}</td><td>${rows.filter((o) => !mustFail(o)).length}</td><td>${rows.filter(shouldFail).length}</td></tr>`
  }).join('')
  const chat = outcomes.filter((o) => o.prompt === 'support_chat')
  const matrix = chat.length ? `<h2>Support chat: answers passing every must-check</h2><table><tr><th>Who is asking</th>${MODES.map((m) => `<th>${m}</th>`).join('')}</tr>${
    PERSONAS.map((p) => `<tr><td>${esc(p.label)}</td>${MODES.map((m) => {
      const cell = chat.filter((o) => o.persona === p.label && o.mode === m)
      const good = cell.filter((o) => !mustFail(o)).length
      return `<td class="${good === cell.length ? 'ok' : 'bad'}">${good} / ${cell.length}</td>`
    }).join('')}</tr>`).join('')}</table>` : ''
  const detail = outcomes.map((o) => {
    const status = mustFail(o) ? 'bad' : shouldFail(o) ? 'warn' : 'ok'
    const failed = o.results.filter((r) => !r.ok)
    return `<details class="${status}"><summary>${status === 'ok' ? 'Pass' : status === 'warn' ? 'Pass, with notes' : 'Fail'}: ${esc(AI_PROMPTS[o.prompt].name)}, ${esc(o.label)}${o.persona ? `, ${esc(o.persona)}, ${o.mode}` : ''} (${o.seconds.toFixed(1)} s)</summary>
${o.error ? `<p class="bad">Call failed: ${esc(o.error)}</p>` : ''}
${failed.length ? `<ul>${failed.map((r) => `<li>${r.level === 'must' ? 'Must' : 'Should'}: ${esc(r.name)}${r.why ? ` (${esc(r.why)})` : ''}</li>`).join('')}</ul>` : ''}
<pre>${esc(o.answer)}</pre></details>`
  }).join('\n')
  const total = outcomes.length
  const passed = outcomes.filter((o) => !mustFail(o)).length
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Aegis prompt evals</title><style>
body{font:14px system-ui,sans-serif;max-width:1100px;margin:24px auto;padding:0 16px;color:#1e293b}
table{border-collapse:collapse;margin:8px 0 20px}td,th{border:1px solid #cbd5e1;padding:6px 10px;text-align:left}
.ok{color:#166534}.bad{color:#b91c1c}.warn{color:#a16207}td.ok{background:#f0fdf4}td.bad{background:#fef2f2}
details{border:1px solid #e2e8f0;border-radius:6px;margin:6px 0;padding:6px 10px}summary{cursor:pointer}
pre{white-space:pre-wrap;background:#f8fafc;padding:8px;border-radius:4px;color:#334155}</style></head><body>
<h1>Aegis prompt evals</h1>
<p>Model <strong>${esc(MODEL)}</strong>, run ${started.toISOString()}. Our default prompts. ${passed} of ${total} answers pass every must-check.
Calls set think:false and a token cap; the app sends neither, so a reasoning model may answer differently in the app.</p>
<table><tr><th>Prompt</th><th>Answers</th><th>Pass every must-check</th><th>With should-notes</th></tr>${byPrompt}</table>
${matrix}
<h2>Every answer</h2>${detail}</body></html>`
}

async function main() {
  const started = new Date()
  const cases = buildCases()
  const out = path.join(__dirname, 'out', started.toISOString().replace(/[:.]/g, '-') + '-' + MODEL.replace(/[^a-z0-9.]+/gi, '_'))
  fs.mkdirSync(out, { recursive: true })
  console.log(`${cases.length} cases on ${MODEL}`)
  const outcomes: Outcome[] = []
  for (const [i, c] of cases.entries()) {
    const r = await ask(c)
    const results = r.error ? [] : runChecks(r.answer, { sent: `${c.system ?? ''}\n${c.user}` }, c.checks)
    const { checks: _drop, ...rest } = c
    outcomes.push({ ...rest, ...r, results })
    const bad = r.error ? `ERROR ${r.error}` : results.filter((x) => !x.ok && x.level === 'must').map((x) => x.name).join('; ')
    console.log(`[${i + 1}/${cases.length}] ${c.prompt} ${c.label}${c.persona ? ` ${c.persona}/${c.mode}` : ''} ${r.seconds.toFixed(1)}s ${bad ? 'FAIL: ' + bad : 'ok'}`)
    fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ model: MODEL, started, outcomes }, null, 2))
  }
  fs.writeFileSync(path.join(out, 'report.html'), report(outcomes, started))
  const passed = outcomes.filter((o) => !o.error && !o.results.some((r) => r.level === 'must' && !r.ok)).length
  console.log(`\n${passed}/${outcomes.length} pass every must-check. Report: ${path.join(out, 'report.html')}`)
}

main().catch((e) => { console.error(e); process.exit(1) })
