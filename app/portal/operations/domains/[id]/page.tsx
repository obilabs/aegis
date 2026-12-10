'use client'

/**
 * One domain: its main details and everything it is linked to. Editing and
 * removing stay on the domains list.
 */
import { useEffect, useState } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { Badge } from '@/components/ui/Badge'
import { RelatedPanel } from '@/components/items/RelatedPanel'

interface Domain {
  id: string
  name: string
  description?: string
  registrar?: string
  expires_at?: string
  dns_provider?: string
  webhost?: string
  mail_provider?: string
  is_active: boolean
  company_name?: string
  isExpiring: boolean
  isExpired: boolean
}

export default function DomainPage() {
  const { id } = useParams<{ id: string }>()
  const [domain, setDomain] = useState<Domain | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/portal/domains')
      .then(r => (r.ok ? r.json() : Promise.reject(r)))
      .then(d => {
        const found = (d.domains || []).find((x: Domain) => x.id === id)
        if (found) setDomain(found)
        else setError('Domain not found')
      })
      .catch(() => setError('Could not load the domain'))
  }, [id])

  if (error) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-red-400">{error}</p>
        <Link href="/portal/operations/domains" className="text-brand-400 hover:underline">Back to domains</Link>
      </div>
    )
  }
  if (!domain) return <p className="text-slate-500">Loading...</p>

  const field = (label: string, value: React.ReactNode) => (
    <div>
      <dt className="text-xs text-slate-500 uppercase tracking-wider">{label}</dt>
      <dd className="text-sm text-slate-200 mt-1 break-words">{value || '-'}</dd>
    </div>
  )

  return (
    <div className="space-y-6">
      <div>
        <Link href="/portal/operations/domains" className="text-sm text-slate-400 hover:text-slate-200">Domains</Link>
        <h1 className="text-2xl font-bold text-slate-100 mt-1">{domain.name}</h1>
        {domain.description && <p className="text-slate-400 mt-1">{domain.description}</p>}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-slate-800 rounded-lg border border-slate-700 p-4">
          <dl className="grid grid-cols-2 gap-4">
            {field('Registrar', domain.registrar)}
            {field('Expires', domain.expires_at
              ? <>
                  {new Date(domain.expires_at).toLocaleDateString()}
                  {domain.isExpired && <span className="ml-2"><Badge tone="red">Expired</Badge></span>}
                  {domain.isExpiring && <span className="ml-2"><Badge tone="amber">Expiring</Badge></span>}
                </>
              : null)}
            {field('DNS', domain.dns_provider)}
            {field('Web host', domain.webhost)}
            {field('Mail', domain.mail_provider)}
            {field('Company', domain.company_name)}
          </dl>
        </section>
        <div>
          <RelatedPanel itemType="domain" itemId={domain.id} />
        </div>
      </div>
    </div>
  )
}
