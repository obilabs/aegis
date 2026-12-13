import { ensurePageAccess } from '@/lib/portal-page-access'

export const dynamic = 'force-dynamic'

// Settings are for administrators (or roles with the settings:read permission).
export default async function Layout({ children }: { children: React.ReactNode }) {
  await ensurePageAccess({ permission: 'settings:read' }, '/portal/settings')
  return <>{children}</>
}
