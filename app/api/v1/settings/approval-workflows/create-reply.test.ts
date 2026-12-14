/**
 * Creating an approval workflow: the POST replies with the new row as `data`
 * (core's item shape), and the form takes the id it switches to from that
 * row (createdWorkflowId). The form used to read `data.workflow.id`, which
 * the reply never had, so a new workflow never opened for its steps.
 */
import { describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createdWorkflowId } from '@/lib/approval-workflow-form'

const ORG = '00000000-0000-4000-8000-000000000001'
const NEW_ID = '40000000-0000-4000-8000-000000000001'

vi.mock('@/lib/require-admin', () => ({
  requireAdmin: vi.fn(async () => ({ userId: '20000000-0000-4000-8000-000000000001', orgId: ORG })),
}))
vi.mock('@/lib/auth', () => ({ auth: { api: { getSession: vi.fn(async () => null) } } }))
vi.mock('@/lib/db', () => ({
  pool: {
    query: vi.fn(async (_sql: string, params: unknown[]) => ({
      rows: [{ id: NEW_ID, organization_id: params[0], name: params[1], workflow_type: params[3], is_active: true }],
    })),
  },
}))

const { POST } = await import('./route')

describe('POST /api/v1/settings/approval-workflows', () => {
  it('replies with the new row, and the form opens that workflow', async () => {
    const res = await POST(new NextRequest('https://aegis.example/api/v1/settings/approval-workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Laptop purchase' }),
    }))
    expect(res).toBeInstanceOf(NextResponse)
    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body.data.id).toBe(NEW_ID)
    expect(body.data.workflow).toBeUndefined()
    // What lib/api-client's api() hands the page is body.data.
    expect(createdWorkflowId(body.data)).toBe(NEW_ID)
  })

  it('finds no id in a reply without one', () => {
    expect(createdWorkflowId(null)).toBeNull()
    expect(createdWorkflowId({ workflow: { id: NEW_ID } })).toBeNull()
    expect(createdWorkflowId({ id: '' })).toBeNull()
  })
})
