import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { getClientIp, logAudit } from '@/lib/audit'
import { AI_PROMPTS, MAX_PROMPT_LENGTH, isAiPromptKey } from '@/lib/ai-prompts'
import { changePrompt, listVersions } from '@/lib/ai-prompts-store'

/**
 * GET  /api/settings/ai/prompts/[key] — the prompt's version history, newest first.
 * POST /api/settings/ai/prompts/[key] — save, reset to our default, or restore
 *      an earlier version. Every change appends a version; nothing is overwritten.
 * Admin only.
 */

const baseVersion = z.string().uuid().nullable()

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    instructions: z.string().trim().min(1, 'The prompt cannot be empty.').max(MAX_PROMPT_LENGTH),
    base_version_id: baseVersion,
  }).strict(),
  z.object({ action: z.literal('reset'), base_version_id: baseVersion }).strict(),
  z.object({
    action: z.literal('restore'),
    version_id: z.string().uuid(),
    base_version_id: baseVersion,
  }).strict(),
])

async function guard(request: NextRequest) {
  const ctx = await getAuthContext(request)
  if (!ctx) return { error: NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 }) }
  if (!(await isAdminRequest(request))) {
    return { error: NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 }) }
  }
  return { ctx }
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const g = await guard(request)
  if ('error' in g) return g.error
  const { key } = await params
  if (!isAiPromptKey(key)) return NextResponse.json({ success: false, error: 'Unknown prompt' }, { status: 404 })
  return NextResponse.json({ success: true, data: await listVersions(key) })
}

/** The audit action for each kind of prompt version. */
const PROMPT_AUDIT_ACTION = { saved: 'ai_prompt.save', reset: 'ai_prompt.reset', restored: 'ai_prompt.restore' } as const

export async function POST(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const g = await guard(request)
  if ('error' in g) return g.error
  const { ctx } = g
  const { key } = await params
  if (!isAiPromptKey(key)) return NextResponse.json({ success: false, error: 'Unknown prompt' }, { status: 404 })

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ success: false, error: parsed.error.issues[0]?.message ?? 'Invalid request' }, { status: 400 })
  }
  const body = parsed.data
  const change =
    body.action === 'save' ? { kind: 'save' as const, instructions: body.instructions }
    : body.action === 'reset' ? { kind: 'reset' as const }
    : { kind: 'restore' as const, versionId: body.version_id }

  const result = await changePrompt(key, change, ctx.userId, body.base_version_id)
  if (!result.ok) return NextResponse.json({ success: false, error: result.error }, { status: result.status })

  const def = AI_PROMPTS[key]
  logAudit({
    orgId: ctx.orgId,
    userId: ctx.userId,
    action: PROMPT_AUDIT_ACTION[result.version.action as keyof typeof PROMPT_AUDIT_ACTION] ?? 'ai_prompt.save',
    actionCategory: 'settings',
    entityType: 'ai_prompt_versions',
    entityId: result.version.id,
    entityName: def.name,
    oldValues: {
      version_id: result.previous?.id ?? null,
      instructions: result.previous?.instructions ?? null,
    },
    newValues: {
      version_id: result.version.id,
      instructions: result.version.instructions,
      restored_from: result.version.restored_from,
    },
    actorIp: getClientIp(request.headers),
  })

  return NextResponse.json({ success: true, data: result.version })
}
