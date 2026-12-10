import { z } from 'zod'

/** Ticket status create/update rules, shared by the API and its tests. */
const fields = {
  name: z.string().trim().min(1, 'Name is required').max(100),
  description: z.string().max(500).nullable(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must look like #3b82f6'),
  icon: z.string().max(50),
  base_status: z.enum(['open', 'pending', 'closed']),
  sla_paused: z.boolean(),
  is_enabled: z.boolean(),
  is_default: z.literal(true),
  sort_order: z.number().int().min(0).max(100000),
}

export const createTicketStatusSchema = z.object({
  name: fields.name,
  description: fields.description.optional(),
  color: fields.color.default('#6366f1'),
  icon: fields.icon.default('clock'),
  base_status: fields.base_status,
  sla_paused: fields.sla_paused.optional(),
}).strict()

export const updateTicketStatusSchema = z.object(fields).partial().strict()
