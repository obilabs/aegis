'use client'

/**
 * Settings > Security recommendations: what core's
 * core_security_recommendations finds for this organization (more than two
 * owners, no emergency account, an emergency account without a second
 * factor or not tested for 90 days). Reads /api/v1/security-recommendations.
 */
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Badge } from '@/components/ui/Badge'
import { apiAll, messageOf } from '@/lib/api-client'

interface Recommendation {
  code: string
  detail: string | null
}

const TEXT: Record<string, { title: string; fix: string; href: string; link: string }> = {
  more_than_two_owners: {
    title: 'More than two owners',
    fix: 'Owners can do everything, including removing each other. Keep two, and give everyone else admin.',
    href: '/portal/settings/users',
    link: 'Users',
  },
  no_recovery_account: {
    title: 'No emergency account',
    fix: 'If every owner is locked out, nobody can get back in. Set up an emergency account.',
    href: '/portal/settings/emergency-access',
    link: 'Emergency access',
  },
  recovery_without_second_factor: {
    title: 'The emergency account has no second factor',
    fix: 'It cannot sign in without one. Sign in with it and turn on two-factor.',
    href: '/portal/settings/emergency-access',
    link: 'Emergency access',
  },
  recovery_test_due: {
    title: 'The emergency account has not been tested in 90 days',
    fix: 'Sign in with it in a private window to make sure the password and code still work.',
    href: '/portal/settings/emergency-access',
    link: 'Emergency access',
  },
}

export default function SecurityRecommendationsPage() {
  const [items, setItems] = useState<Recommendation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    apiAll<Recommendation>('/api/v1/security-recommendations')
      .then(setItems)
      .catch(err => setError(messageOf(err, 'Could not load the recommendations')))
      .finally(() => setLoading(false))
  }, [])

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h1 className="text-2xl font-bold text-slate-100">Security recommendations</h1>
        <p className="text-slate-400 mt-1">Checks on who holds owner and on the emergency account.</p>
      </div>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <div className="bg-slate-800 rounded-lg border border-slate-700 divide-y divide-slate-700">
        {loading ? (
          <p className="p-6 text-center text-slate-500">Loading...</p>
        ) : items.length === 0 ? (
          <p className="p-6 text-sm text-slate-300">Nothing to fix.</p>
        ) : items.map(r => {
          const t = TEXT[r.code]
          return (
            <div key={r.code} className="p-4 space-y-1">
              <div className="flex items-center gap-2">
                <Badge tone="amber">Recommended</Badge>
                <span className="font-medium text-slate-100">{t?.title ?? r.code}</span>
              </div>
              {r.detail && <p className="text-sm text-slate-400">{r.detail}</p>}
              {t && (
                <p className="text-sm text-slate-300">
                  {t.fix}{' '}
                  <Link href={t.href} className="text-brand-400 hover:text-brand-300">{t.link}</Link>
                </p>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
