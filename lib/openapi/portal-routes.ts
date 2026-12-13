import { z } from 'zod'
import { registry, CoreErrorSchema } from './registry'

const uuid = () => z.string().uuid()

// ---------------------------------------------------------------------------
// Portal: Dashboard
// ---------------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: '/api/portal/dashboard',
  summary: 'Dashboard summary',
  description: 'Returns aggregated dashboard data (ticket counts, SLA metrics, recent activity).',
  tags: ['Portal — Dashboard'],
  security: [{ BearerAuth: [] }],
  responses: {
    200: { description: 'Dashboard summary data' },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/portal/dashboard/policy-progress',
  summary: 'Policy review progress',
  description: 'Returns the authenticated user\'s policy acknowledgment progress.',
  tags: ['Portal — Dashboard'],
  security: [{ BearerAuth: [] }],
  responses: {
    200: {
      description: 'Policy progress',
      content: {
        'application/json': {
          schema: z.object({
            acknowledged: z.number().int(),
            total: z.number().int(),
            percentage: z.number(),
          }).openapi('PolicyProgress'),
        },
      },
    },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/portal/dashboard/training-progress',
  summary: 'Training completion progress',
  description: 'Returns assigned training articles with completion status for the authenticated user.',
  tags: ['Portal — Dashboard'],
  security: [{ BearerAuth: [] }],
  responses: {
    200: { description: 'Training progress with article-level detail' },
  },
})

// ---------------------------------------------------------------------------
// Portal: AI Chat
// ---------------------------------------------------------------------------

registry.registerPath({
  method: 'post',
  path: '/api/v1/ai/chat',
  summary: 'AI chat',
  description: 'Sends a message to the AI assistant. Answers with context from KB articles and ticket history.',
  tags: ['AI'],
  security: [{ BearerAuth: [] }, { ApiKeyAuth: [] }],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            message: z.string().openapi({ description: 'User message' }),
            session_id: uuid().optional().openapi({ description: 'Continue this chat session' }),
          }).openapi('AIChatMessage'),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'The answer',
      content: {
        'application/json': {
          schema: z.object({
            data: z.object({
              response: z.string(),
              model: z.string(),
              provider: z.string(),
              sources: z.array(z.object({ title: z.string(), type: z.string(), url: z.string() })),
              session_id: uuid(),
              kb_gap: z.boolean(),
            }),
          }).openapi('AIChatReply'),
        },
      },
    },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})
