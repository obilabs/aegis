'use client'

/**
 * One vault credential: its details (never the secret) and everything it is
 * used on. Change password and Edit open the same dialogs as the vault list.
 */
import { api, ApiError, messageOf } from '@/lib/api-client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { RelatedPanel } from '@/components/items/RelatedPanel'
import {
  ChangePasswordDialog,
  CredentialFormDialog,
  type EditableCredential,
} from '@/components/credentials/CredentialDialogs'

interface Credential extends EditableCredential {
  passwordChangedAt?: string | null
  companyName?: string | null
  isExpiring: boolean
  isExpired: boolean
}

export default function CredentialPage() {
  const { id } = useParams<{ id: string }>()
  const router = useRouter()
  const [credential, setCredential] = useState<Credential | null>(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [changing, setChanging] = useState(false)
  // Bumped after a change so the Related panel and dialogs reload.
  const [version, setVersion] = useState(0)
  const loadedOnce = useRef(false)

  const load = useCallback(async () => {
    try {
      setCredential(await api(`/api/v1/credentials/${id}`))
    } catch (err) {
      // Deleted from the Edit dialog: back to the vault.
      if (err instanceof ApiError && err.status === 404 && loadedOnce.current) { router.push('/portal/credentials'); return }
      setError(messageOf(err, 'Credential not found'))
    }
  }, [id, router])

  useEffect(() => { load() }, [load])

  if (error) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-red-400">{error}</p>
        <Link href="/portal/credentials" className="text-brand-400 hover:underline">Back to the vault</Link>
      </div>
    )
  }
  if (!credential) return <p className="text-slate-500">Loading...</p>

  const field = (label: string, value: React.ReactNode) => (
    <div>
      <dt className="text-xs text-slate-500 uppercase tracking-wider">{label}</dt>
      <dd className="text-sm text-slate-200 mt-1 break-words">{value || '-'}</dd>
    </div>
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/portal/credentials" className="text-sm text-slate-400 hover:text-slate-200">Credential vault</Link>
          <h1 className="text-2xl font-bold text-slate-100 mt-1">{credential.name}</h1>
          {credential.description && <p className="text-slate-400 mt-1">{credential.description}</p>}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setChanging(true)}>Change password</Button>
          <Button variant="secondary" onClick={() => setEditing(true)}>Edit</Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-slate-800 rounded-lg border border-slate-700 p-4">
          <dl className="grid grid-cols-2 gap-4">
            {field('Username', credential.username && <code className="bg-slate-900 px-2 py-0.5 rounded">{credential.username}</code>)}
            {field('Category', <Badge tone="slate">{credential.category}</Badge>)}
            {field('Address', credential.uri)}
            {field('Company', credential.companyName)}
            {field('Last rotated', credential.passwordChangedAt ? new Date(credential.passwordChangedAt).toLocaleDateString() : 'Never')}
            {field('Expires', credential.expiresAt
              ? <>
                  {new Date(credential.expiresAt).toLocaleDateString()}
                  {credential.isExpired && <span className="ml-2"><Badge tone="red">Expired</Badge></span>}
                  {credential.isExpiring && <span className="ml-2"><Badge tone="amber">Expiring</Badge></span>}
                </>
              : null)}
          </dl>
          <p className="text-xs text-slate-500 mt-4">The password is shown and copied from the vault list, where every view is logged.</p>
        </section>
        <div>
          <RelatedPanel key={version} itemType="credential" itemId={credential.id} title="Used on" />
        </div>
      </div>

      <CredentialFormDialog
        open={editing}
        credential={credential}
        onClose={() => setEditing(false)}
        onSaved={() => { loadedOnce.current = true; load() }}
      />
      <ChangePasswordDialog
        open={changing}
        credential={credential}
        onClose={() => setChanging(false)}
        onSaved={() => { load(); setVersion(v => v + 1) }}
      />
    </div>
  )
}
