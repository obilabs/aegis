import { NextRequest, NextResponse } from 'next/server'
import { isAdminRequest } from '@/lib/access'
import { getAuthContext } from '@/lib/org'
import { AI_PROMPT_KEYS, AI_PROMPTS } from '@/lib/ai-prompts'
import { defaultHash, latestVersions } from '@/lib/ai-prompts-store'
import { fail, ok, pageOf, readListQuery } from '@/lib/api-reply'

/**
 * GET /api/v1/settings/ai/prompts
 * Every editable AI prompt: our default, what Aegis always adds, the text in
 * use and its latest version. Admin only.
 */
export async function GET(request: NextRequest) {
  const q = readListQuery(request)
  if (q instanceof NextResponse) return q
  const ctx = await getAuthContext(request)
  if (!ctx) return fail(401, 'unauthorized', 'Unauthorized')
  if (!(await isAdminRequest(request))) {
    return fail(403, 'forbidden', 'Forbidden')
  }

  const latest = await latestVersions()
  const prompts = AI_PROMPT_KEYS.map((key) => {
    const def = AI_PROMPTS[key]
    const version = latest.get(key) ?? null
    const customised = !!version && version.instructions !== null
    return {
      key,
      name: def.name,
      used_by: def.usedBy,
      description: def.description,
      fixed: def.fixed,
      default_instructions: def.defaultInstructions,
      instructions: customised ? version!.instructions : def.defaultInstructions,
      customised,
      // The organization edited this against an older default of ours.
      default_changed: customised && version!.default_hash !== defaultHash(key),
      version,
    }
  })
  return pageOf(prompts, q)
}
