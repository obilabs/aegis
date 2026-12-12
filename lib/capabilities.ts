/**
 * The capabilities a role can be granted, with the words the roles screen
 * shows. No database import, so client components can use it. The role
 * routes validate against CAPABILITIES and the roles screen lists
 * CAPABILITY_OPTIONS: add a capability here and nowhere else.
 */

export const CAPABILITIES = [
  'triage',
  'bulk_actions',
  'reports',
  'settings',
  'user_management',
  'credentials',
  'license_costs',
] as const

export type Capability = (typeof CAPABILITIES)[number]

export const CAPABILITY_OPTIONS: ReadonlyArray<{ key: Capability; label: string; description: string }> = [
  { key: 'triage', label: 'Triage', description: 'View unassigned ticket pool and classify tickets' },
  { key: 'bulk_actions', label: 'Bulk Actions', description: 'Perform bulk operations on tickets' },
  { key: 'reports', label: 'Reports', description: 'Access reports and analytics' },
  { key: 'settings', label: 'Settings', description: 'Access system settings' },
  { key: 'user_management', label: 'User Management', description: 'Create and manage users' },
  { key: 'credentials', label: 'Credential Vault', description: 'View, reveal, and manage stored credentials (admins always have this)' },
  {
    key: 'license_costs',
    label: "See everyone's license costs",
    description: 'Requests > License costs shows every person and the totals by job title and department, not only the people below them (for HR; admins always have this)',
  },
]
