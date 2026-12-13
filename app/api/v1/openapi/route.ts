import { getOpenApiSpec } from '@/lib/openapi/spec'
import { NextResponse } from 'next/server'
import { fail } from '@/lib/api-reply'

export async function GET() {
  try {
    const spec = getOpenApiSpec()
    return NextResponse.json(spec, {
      headers: {
        'Cache-Control': 'public, max-age=3600',
      },
    })
  } catch (error) {
    console.error('OpenAPI spec generation failed:', error)
    const message = error instanceof Error ? error.message : String(error)
    return fail(500, 'internal_error', 'Failed to generate OpenAPI spec', message)
  }
}
