import { ensurePageAccess } from '@/lib/portal-page-access'

export const dynamic = 'force-dynamic'

// Reports need the reports:read permission, like their API and the Reports link.
export default async function Layout({ children }: { children: React.ReactNode }) {
  await ensurePageAccess({ permission: 'reports:read' }, '/portal/reports')
  return <>{children}</>
}
