import { z } from 'zod'
import { registry, CoreErrorSchema } from './registry'

const uuid = () => z.string().uuid()
const datetime = () => z.string().datetime()
const email = () => z.string().email()

// ---------------------------------------------------------------------------
// Tickets
// ---------------------------------------------------------------------------

const TicketSchema = z.object({
  id: uuid(),
  ticket_number: z.number().int(),
  prefix: z.string(),
  subject: z.string(),
  description: z.string(),
  priority: z.enum(['low', 'medium', 'high', 'urgent', 'critical']),
  source: z.string(),
  status: z.string().nullable(),
  base_status: z.string().nullable(),
  status_color: z.string().nullable(),
  category: z.string().nullable(),
  contact_name: z.string().nullable(),
  contact_email: z.string().nullable(),
  contact_is_deleted: z.boolean(),
  assigned_to_name: z.string().nullable(),
  assigned_to_email: z.string().nullable(),
  is_scheduled: z.boolean(),
  scheduled_for: datetime().nullable(),
  scheduling_active_from: datetime().nullable(),
  action_date_type: z.string().nullable(),
  lead_time_days: z.number().int().nullable(),
  created_at: datetime(),
  updated_at: datetime(),
  resolved_at: datetime().nullable(),
}).openapi('Ticket')

const CreateTicketSchema = z.object({
  subject: z.string().openapi({ description: 'Ticket subject line' }),
  description: z.string().openapi({ description: 'Ticket body (rich text, sanitized)' }),
  priority: z.enum(['low', 'medium', 'high', 'urgent', 'critical']).optional().openapi({ description: "Defaults to the type's default priority, else medium" }),
  type: z.enum(['incident', 'problem', 'change', 'service_request']).optional().openapi({ description: 'Defaults to incident. Change and problem: staff only for a session or personal key' }),
  category: z.string().optional().openapi({ description: 'Category name (matched case-insensitively)' }),
  contact_email: email().optional().openapi({ description: "The contact (an existing person). A session or personal key defaults to the caller's own" }),
  source: z.string().optional().openapi({ description: 'For a key: where the ticket came from, default "api". A session is always "portal"' }),
  change_type: z.enum(['standard', 'normal', 'emergency']).optional(),
  risk_level: z.string().optional(),
  implementation_plan: z.string().optional(),
  rollback_plan: z.string().optional(),
  scheduled_start: z.string().optional(),
  scheduled_end: z.string().optional(),
  change_areas: z.array(z.string()).optional(),
  related_ticket_ids: z.array(uuid()).optional().openapi({ description: 'Problem: the incidents it caused' }),
  impact: z.string().optional(),
  action_date_type: z.enum(['complete_by', 'scheduled_for']).optional(),
  scheduled_for: datetime().optional(),
  lead_time_days: z.number().int().min(1).max(30).optional(),
}).openapi('CreateTicket')

const TicketCreatedSchema = z.object({
  data: z.object({
    id: uuid(),
    ticket_number: z.number().int(),
    prefix: z.string(),
    reference: z.string().openapi({ description: 'Full reference, e.g. INC-42' }),
    created_at: datetime(),
  }),
}).openapi('TicketCreated')

const WHO_SEES = 'A session or personal key sees the tickets its role\'s ticket access allows (own, team or all); an organization key (service, vendor, MTP pairing) needs the scope and sees the organization.'

registry.registerPath({
  method: 'get',
  path: '/api/v1/tickets',
  summary: 'List tickets',
  description: `Tickets, newest first. ${WHO_SEES} A key needs tickets:read.`,
  tags: ['Tickets'],
  security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
  request: {
    query: z.object({
      limit: z.string().optional().openapi({ description: '1..500, default 50' }),
      cursor: z.string().optional().openapi({ description: 'next_cursor of the previous page' }),
      status: z.string().optional().openapi({ description: 'Status name' }),
      base_status: z.string().optional().openapi({ description: 'open, pending or closed' }),
      priority: z.string().optional(),
      category: z.string().optional().openapi({ description: 'Category name' }),
      search: z.string().optional().openapi({ description: 'Subject, number, contact name or category' }),
      updated_since: z.string().optional().openapi({ description: 'ISO 8601 timestamp' }),
    }),
  },
  responses: {
    200: {
      description: 'A page of tickets',
      content: { 'application/json': { schema: z.object({ data: z.array(TicketSchema), next_cursor: z.string().nullable() }) } },
    },
    400: { description: 'Bad limit or cursor', content: { 'application/json': { schema: CoreErrorSchema } } },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
    403: { description: 'A key without tickets:read', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/v1/tickets/counts',
  summary: 'Count tickets by status and category',
  description: `Counts over the tickets the caller may see. ${WHO_SEES}`,
  tags: ['Tickets'],
  security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
  responses: {
    200: {
      description: 'Counts',
      content: {
        'application/json': {
          schema: z.object({ data: z.object({ total: z.number().int(), by_status: z.record(z.string(), z.number().int()), by_category: z.record(z.string(), z.number().int()) }) }),
        },
      },
    },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/tickets',
  summary: 'Create a ticket',
  description: 'Subject and description are required. A key needs tickets:write; a vendor or MTP pairing key also sends the actor headers.',
  tags: ['Tickets'],
  security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
  request: {
    body: { content: { 'application/json': { schema: CreateTicketSchema } } },
  },
  responses: {
    201: {
      description: 'Ticket created',
      content: { 'application/json': { schema: TicketCreatedSchema } },
    },
    400: { description: 'Validation error', content: { 'application/json': { schema: CoreErrorSchema } } },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
    403: { description: 'Missing scope, or a change or problem ticket from an end user', content: { 'application/json': { schema: CoreErrorSchema } } },
    412: { description: 'Vendor or MTP key without the actor headers', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/v1/tickets/{id}',
  summary: 'Get ticket detail',
  description: 'A ticket with its replies, links and suggestions (browser session). A ticket outside the caller\'s ticket access is 404; internal notes are hidden from end users.',
  tags: ['Tickets'],
  security: [{ BearerAuth: [] }],
  request: { params: z.object({ id: uuid() }) },
  responses: {
    200: { description: 'Ticket details' },
    404: { description: 'Ticket not found', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'patch',
  path: '/api/v1/tickets/{id}',
  summary: 'Update ticket',
  description: 'Status, priority, category, assignment (browser session). Reassignment needs triage; end users do not edit tickets.',
  tags: ['Tickets'],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({ id: uuid() }),
    body: {
      content: {
        'application/json': {
          schema: z.object({
            status_id: uuid().optional(),
            priority: z.string().optional(),
            assigned_to: uuid().nullable().optional(),
            category_id: uuid().nullable().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: { description: 'Updated' },
    403: { description: 'Not allowed', content: { 'application/json': { schema: CoreErrorSchema } } },
    404: { description: 'Ticket not found', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/v1/queue',
  summary: 'Get the work queue',
  description: 'Scored tickets in mine, team and unassigned sections (browser session, staff).',
  tags: ['Tickets'],
  security: [{ BearerAuth: [] }],
  responses: { 200: { description: 'Queue' }, 403: { description: 'Forbidden', content: { 'application/json': { schema: CoreErrorSchema } } } },
})

registry.registerPath({
  method: 'get',
  path: '/api/v1/queue/stats',
  summary: 'Queue statistics',
  description: 'Queue health metrics (browser session, staff).',
  tags: ['Tickets'],
  security: [{ BearerAuth: [] }],
  responses: { 200: { description: 'Queue statistics' } },
})

// ---------------------------------------------------------------------------
// People, companies, departments, accounts and groups (core shapes)
// ---------------------------------------------------------------------------

/**
 * The bodies and replies are @obilabs/core's (CORE_ENDPOINTS: people.*,
 * companies.*, departments.*, accounts.*, groups.*), checked by the contract
 * tests; they are described here, not repeated as schemas.
 */
const directory: Array<{ method: 'get' | 'post' | 'patch' | 'put' | 'delete'; path: string; summary: string; description: string; tag: string }> = [
  { method: 'get', path: '/api/v1/people', tag: 'People', summary: 'List people (core people.list)',
    description: 'Needs people:read (session or key). Filters: person_type, company_id, department_id, search; include_deleted=true for an administrator. account_id is filled only for a caller with accounts:read. Lists honour limit and cursor.' },
  { method: 'post', path: '/api/v1/people', tag: 'People', summary: 'Create a person (core people.create)', description: 'Browser session with people:write.' },
  { method: 'get', path: '/api/v1/people/{id}', tag: 'People', summary: 'Get a person (core people.get)', description: 'Needs people:read.' },
  { method: 'patch', path: '/api/v1/people/{id}', tag: 'People', summary: 'Update a person (core people.update)', description: 'Browser session with people:write. A manager is checked for loops.' },
  { method: 'delete', path: '/api/v1/people/{id}', tag: 'People', summary: 'Delete a person (core people.delete)',
    description: 'Browser session with people:delete. A soft delete: the account is suspended and seats given back; those seats are in the X-Aegis-Released-Seats header.' },
  { method: 'get', path: '/api/v1/people/counts', tag: 'People', summary: 'People per company or department', description: 'by=company|department. Needs people:read.' },
  { method: 'get', path: '/api/v1/companies', tag: 'People', summary: 'List companies (core companies.list)', description: 'Staff. Filters: company_type, search, include_deleted.' },
  { method: 'post', path: '/api/v1/companies', tag: 'People', summary: 'Create a company (core companies.create)', description: 'Staff. company_type is customer, prospect, vendor or partner.' },
  { method: 'get', path: '/api/v1/companies/{id}', tag: 'People', summary: 'Get a company (core companies.get)', description: 'Staff.' },
  { method: 'patch', path: '/api/v1/companies/{id}', tag: 'People', summary: 'Update a company (core companies.update)', description: 'Staff. The account manager is a current person.' },
  { method: 'delete', path: '/api/v1/companies/{id}', tag: 'People', summary: 'Delete a company (core companies.delete)', description: 'Staff. A soft delete.' },
  { method: 'get', path: '/api/v1/companies/{id}/address', tag: 'People', summary: "A company's address", description: 'Staff. Read from the company site (core locations).' },
  { method: 'put', path: '/api/v1/companies/{id}/address', tag: 'People', summary: "Set a company's address", description: 'Staff. Writes the company site.' },
  { method: 'get', path: '/api/v1/departments', tag: 'People', summary: 'List departments (core departments.list)', description: 'Staff. Active departments; build the tree from parent_id.' },
  { method: 'post', path: '/api/v1/departments', tag: 'People', summary: 'Create a department (core departments.create)', description: 'departments:write.' },
  { method: 'patch', path: '/api/v1/departments/{id}', tag: 'People', summary: 'Update a department (core departments.update)', description: 'departments:write.' },
  { method: 'delete', path: '/api/v1/departments/{id}', tag: 'People', summary: 'Delete a department (core departments.delete)', description: 'departments:delete. Refused while it has sub-departments.' },
  { method: 'get', path: '/api/v1/accounts', tag: 'Accounts', summary: 'List accounts (core accounts.list)', description: 'accounts:read. status (repeatable) and assignable=true.' },
  { method: 'get', path: '/api/v1/accounts/names', tag: 'Accounts', summary: 'Account names for pickers', description: 'Staff. id, person_id, name and email of active accounts; status=active,invited adds invited ones; assignable=true.' },
  { method: 'get', path: '/api/v1/accounts/roles', tag: 'Accounts', summary: "Every account's roles", description: 'Staff. core accountRole rows.' },
  { method: 'post', path: '/api/v1/accounts/invitations', tag: 'Accounts', summary: 'Invite someone',
    description: 'accounts:write. Creates an invited account (with a role that is never an administrator role) and replies with a one-time set-password link.' },
  { method: 'get', path: '/api/v1/accounts/{id}', tag: 'Accounts', summary: 'Get an account (core accounts.get)', description: 'Your own, or accounts:read.' },
  { method: 'get', path: '/api/v1/accounts/{id}/roles', tag: 'Accounts', summary: "An account's roles (core accounts.roles.list)", description: 'Your own, or accounts:read.' },
  { method: 'post', path: '/api/v1/accounts/{id}/roles', tag: 'Accounts', summary: 'Grant a role (core accounts.roles.grant)', description: 'accounts:write; only an owner or admin grants, only an administrator grants an administrator role, nobody their own.' },
  { method: 'delete', path: '/api/v1/accounts/{id}/roles/{role_id}', tag: 'Accounts', summary: 'Remove a role (core accounts.roles.revoke)', description: 'As granting. The last administrator keeps admin access.' },
  { method: 'get', path: '/api/v1/accounts/{id}/sessions', tag: 'Accounts', summary: "An account's devices (core accounts.sessions.list)", description: 'Your own, or accounts:read. Live sessions, most recently active first.' },
  { method: 'post', path: '/api/v1/accounts/{id}/sessions/end-all', tag: 'Accounts', summary: 'Sign a person out everywhere (core accounts.sessions.end_all)', description: 'accounts:write and core\'s target rule (only an owner acts on an owner, an owner or admin on an admin). `{ ended }`.' },
  { method: 'post', path: '/api/v1/accounts/{id}/suspend', tag: 'Accounts', summary: 'Suspend an account (core accounts.suspend)', description: 'accounts:write. Ends its sessions and gives back its seats (X-Aegis-Released-Seats).' },
  { method: 'post', path: '/api/v1/accounts/{id}/unsuspend', tag: 'Accounts', summary: 'Reactivate an account (core accounts.unsuspend)', description: 'accounts:write.' },
  { method: 'post', path: '/api/v1/accounts/{id}/password-reset', tag: 'Accounts', summary: 'Password reset link', description: 'accounts:write. Replies with a one-time set-password link.' },
  { method: 'get', path: '/api/v1/groups', tag: 'People', summary: 'List people groups (core groups.list)', description: 'groups:read. The built-in All staff group has builtin_key all_staff.' },
  { method: 'get', path: '/api/v1/groups/{id}/members', tag: 'People', summary: 'Group members (core groups.members.list)', description: 'groups:read.' },
  { method: 'get', path: '/api/v1/groups/{id}/rules', tag: 'People', summary: 'Group rules (core groups.rules.list)', description: 'groups:read.' },
]

for (const r of directory) {
  registry.registerPath({
    method: r.method,
    path: r.path,
    summary: r.summary,
    description: r.description,
    tags: [r.tag],
    security: r.tag === 'People' && r.method === 'get' && r.path.startsWith('/api/v1/people')
      ? [{ ApiKeyAuth: [] }, { BearerAuth: [] }]
      : [{ BearerAuth: [] }],
    responses: {
      200: { description: 'Core reply shape' },
      401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
      403: { description: 'Forbidden', content: { 'application/json': { schema: CoreErrorSchema } } },
    },
  })
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

const AssetSchema = z.object({
  id: uuid(),
  name: z.string(),
  asset_tag: z.string().nullable(),
  serial_number: z.string().nullable(),
  make: z.string().nullable(),
  model: z.string().nullable(),
  status: z.string(),
  primary_ip: z.string().nullable(),
  os: z.string().nullable(),
  warranty_expire: z.string().nullable(),
  type: z.string().nullable(),
  assigned_to: z.string().nullable(),
  assigned_email: z.string().nullable(),
  location: z.string().nullable(),
  contact_is_deleted: z.boolean().optional().openapi({ description: 'Browser session only: the assigned person has left' }),
  created_at: datetime(),
  updated_at: datetime(),
}).openapi('Asset')

registry.registerPath({
  method: 'get',
  path: '/api/v1/assets',
  summary: 'List assets',
  description: 'The assets of the organization, newest change first. A browser session must be staff (admin, or team or all ticket access). An API key needs assets:read; a personal key also needs its owner to be staff.',
  tags: ['Assets'],
  security: [{ ApiKeyAuth: [] }, { BearerAuth: [] }],
  request: {
    query: z.object({
      limit: z.string().optional().openapi({ description: '1 to 500, default 100' }),
      cursor: z.string().optional().openapi({ description: 'next_cursor of the previous page' }),
      status: z.string().optional().openapi({ description: 'Filter by asset status (active, deployed, storage, retired, disposed)' }),
      type: z.string().optional().openapi({ description: 'Filter by asset type name' }),
    }),
  },
  responses: {
    200: {
      description: 'One page of assets',
      content: {
        'application/json': {
          schema: z.object({ data: z.array(AssetSchema), next_cursor: z.string().nullable() }),
        },
      },
    },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
    403: { description: 'Forbidden', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

// ---------------------------------------------------------------------------
// Locations (core locations.list)
// ---------------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: '/api/v1/locations',
  summary: 'List locations',
  description: "Core locations.list: the organization's active locations (country > region > city > site). Staff only.",
  tags: ['Locations'],
  security: [{ BearerAuth: [] }],
  request: {
    query: z.object({
      type: z.enum(['country', 'region', 'city', 'site']).optional(),
      limit: z.string().optional().openapi({ description: '1 to 500, default 100' }),
      cursor: z.string().optional().openapi({ description: 'next_cursor of the previous page' }),
    }),
  },
  responses: {
    200: { description: 'One page of core location rows' },
    403: { description: 'Forbidden', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

// ---------------------------------------------------------------------------
// Service catalog and requests
// ---------------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: '/api/v1/catalog',
  summary: 'List catalog items',
  description: 'The requestable service catalog items and the catalog categories: `{ data: { items, categories } }`. Any signed-in person.',
  tags: ['Service Catalog'],
  security: [{ BearerAuth: [] }],
  responses: {
    200: { description: 'Catalog items with categories' },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/v1/catalog/{slug}',
  summary: 'Get catalog item detail',
  description: 'One catalog item with its request form definition.',
  tags: ['Service Catalog'],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({ slug: z.string() }).openapi('CatalogSlugParam'),
  },
  responses: {
    200: { description: 'Catalog item with form definition' },
    404: { description: 'Not found', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'post',
  path: '/api/v1/requests',
  summary: 'Submit a service request',
  description: 'Submits a service request for a catalog item, as the signed-in person. Who approves is fixed at submit.',
  tags: ['Service Catalog'],
  security: [{ BearerAuth: [] }],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            catalog_item_id: uuid(),
            form_responses: z.record(z.string(), z.any()).optional().openapi({ description: 'Answers to the catalog item form' }),
            justification: z.string().optional(),
          }).openapi('SubmitServiceRequest'),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Service request created',
      content: {
        'application/json': {
          schema: z.object({
            data: z.object({ id: uuid(), request_number: z.number().int(), status: z.enum(['pending_approval', 'approved']) }),
          }),
        },
      },
    },
    400: { description: 'Validation error', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

// ---------------------------------------------------------------------------
// Features (core features.list / features.update)
// ---------------------------------------------------------------------------

const FeatureSchema = z.object({
  feature_key: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  maturity: z.enum(['stable', 'preview', 'experimental']),
  is_enabled: z.boolean(),
}).openapi('Feature')

registry.registerPath({
  method: 'get',
  path: '/api/v1/features',
  summary: 'List features',
  description: 'Every feature of this build with whether it is on. Before sign-in every feature shows its default.',
  tags: ['Features'],
  request: {
    query: z.object({
      limit: z.string().optional().openapi({ description: '1 to 500, default 100' }),
      cursor: z.string().optional().openapi({ description: 'next_cursor of the previous page' }),
    }),
  },
  responses: {
    200: {
      description: 'One page of features',
      content: {
        'application/json': {
          schema: z.object({ data: z.array(FeatureSchema), next_cursor: z.string().nullable() }),
        },
      },
    },
    400: { description: 'Bad limit or cursor', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'patch',
  path: '/api/v1/features/{feature_key}',
  summary: 'Turn a feature on or off',
  description: 'Administrators only.',
  tags: ['Features'],
  security: [{ BearerAuth: [] }],
  request: {
    params: z.object({ feature_key: z.string() }),
    body: { content: { 'application/json': { schema: z.object({ is_enabled: z.boolean() }).strict() } } },
  },
  responses: {
    200: { description: 'The feature', content: { 'application/json': { schema: z.object({ data: FeatureSchema }) } } },
    400: { description: 'Body does not match', content: { 'application/json': { schema: CoreErrorSchema } } },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
    403: { description: 'Not an administrator', content: { 'application/json': { schema: CoreErrorSchema } } },
    404: { description: 'No such feature', content: { 'application/json': { schema: CoreErrorSchema } } },
    409: { description: 'This feature cannot be turned off', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

// ---------------------------------------------------------------------------
// Job titles and employment types (core job_titles.* / employment_types.*)
// ---------------------------------------------------------------------------

const DirectoryTermSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  description: z.string().nullable(),
  is_active: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi('DirectoryTerm')

const listQuery = z.object({
  limit: z.string().optional().openapi({ description: '1 to 500, default 100' }),
  cursor: z.string().optional().openapi({ description: 'next_cursor of the previous page' }),
})

for (const [path, noun] of [['/api/v1/job-titles', 'job titles'], ['/api/v1/employment-types', 'employment types']] as const) {
  registry.registerPath({
    method: 'get',
    path,
    summary: `List ${noun}`,
    description: `The active ${noun}. Staff sessions.`,
    tags: ['Directory'],
    request: { query: listQuery },
    responses: {
      200: {
        description: `One page of ${noun}`,
        content: { 'application/json': { schema: z.object({ data: z.array(DirectoryTermSchema), next_cursor: z.string().nullable() }) } },
      },
      400: { description: 'Bad limit or cursor', content: { 'application/json': { schema: CoreErrorSchema } } },
      401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
      403: { description: 'Not staff', content: { 'application/json': { schema: CoreErrorSchema } } },
    },
  })
}

registry.registerPath({
  method: 'post',
  path: '/api/v1/job-titles',
  summary: 'Add a job title',
  description: 'Administrators only.',
  tags: ['Directory'],
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({ name: z.string(), description: z.string().nullable().optional(), is_active: z.boolean().optional() }).strict(),
        },
      },
    },
  },
  responses: {
    201: { description: 'The job title', content: { 'application/json': { schema: z.object({ data: DirectoryTermSchema }) } } },
    400: { description: 'Body does not match', content: { 'application/json': { schema: CoreErrorSchema } } },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
    403: { description: 'Not an administrator', content: { 'application/json': { schema: CoreErrorSchema } } },
    409: { description: 'A job title with this name exists', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

// ---------------------------------------------------------------------------
// Knowledge base (signed-in viewer; visibility from lib/kb-visibility.ts)
// ---------------------------------------------------------------------------

registry.registerPath({
  method: 'get',
  path: '/api/v1/kb',
  summary: 'List KB categories',
  description: 'Returns the top-level knowledge base categories that hold an article the caller can open. Each count includes the articles in its sub-categories.',
  tags: ['Knowledge Base'],
  security: [{ BearerAuth: [] }],
  responses: {
    200: { description: '`{ data: { categories, featuredArticles, recentArticles, can_manage } }`' },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})

registry.registerPath({
  method: 'get',
  path: '/api/v1/kb/search',
  summary: 'Search KB articles',
  description: 'Full-text search across knowledge base articles. With `category` and no `q`, lists the articles filed directly in that category and returns its `path` (the categories above it) and `subcategories` (those holding an article the caller can open).',
  tags: ['Knowledge Base'],
  security: [{ BearerAuth: [] }],
  request: {
    query: z.object({
      q: z.string().openapi({ description: 'Search query' }),
    }).openapi('KBSearchQuery'),
  },
  responses: {
    200: { description: '`{ data: { articles, ... } }`: only articles the caller may read' },
    401: { description: 'Unauthorized', content: { 'application/json': { schema: CoreErrorSchema } } },
  },
})
