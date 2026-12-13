'use client'

/**
 * Service requests whose waiting approval step the current user decides: as
 * its approver (the requester's manager or the owner), as the approver's
 * stand-in (Settings > Delegation), or as IT for an IT step
 * (lib/request-routing.ts). IT also sees the steps waiting on someone else and
 * may decide one in their place, after a warning naming who, which step it
 * skips, what follows and the cost, with a reason that goes to the audit log.
 */
import { api, errorMessage } from '@/lib/api-client'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'

interface PendingApproval {
  id: string
  request_number: number
  status: string
  priority: string
  form_responses: Record<string, any>
  justification: string | null
  submitted_at: string
  total_cost: number | null
  item_name: string
  item_slug: string
  item_icon: string | null
  requires_approval: boolean
  requester_name: string
  requester_email: string | null
  requester_department: string | null
  requester_title: string | null
  decided_as: 'manager' | 'owner' | 'it' | 'stand_in' | 'it_override'
  approver_kind: 'manager' | 'owner' | 'it'
  approver_name: string | null
  step_kind_label: string
  /** Why this step went to its approver. */
  why: string
  /** For IT deciding in an approver's place: what to warn about. */
  override: { inPlaceOf: string; skips: string[]; then: string; costs: string[] } | null
  application_name: string | null
  /** "<Name> already holds <License> on <Service>." A warning, not a block. */
  already_holds_message: string | null
  /** Answers shown by name (an application field stores the id). */
  form_display: Record<string, string>
  service_name: string | null
}

/** An action being confirmed: reject (always needs a reason) or an override approve. */
interface Pending {
  id: string
  name: string
  action: 'approve' | 'reject'
  override: PendingApproval['override']
}

export default function ApprovalsPage() {
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  const [waiting, setWaiting] = useState<PendingApproval[]>([])
  const [loading, setLoading] = useState(true)
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    fetchApprovals()
  }, [])

  async function fetchApprovals() {
    try {
      const data = await api<{ approvals: PendingApproval[]; waiting: PendingApproval[] }>('/api/v1/requests/approvals')
      setApprovals(data.approvals || [])
      setWaiting(data.waiting || [])
    } catch {
      // silent
    } finally {
      setLoading(false)
    }
  }

  function removeLocally(id: string) {
    setApprovals(prev => prev.filter(a => a.id !== id))
    setWaiting(prev => prev.filter(a => a.id !== id))
  }

  async function send(id: string, action: 'approve' | 'reject', why?: string): Promise<boolean> {
    setActionLoading(id)
    setError('')
    try {
      const res = await fetch(`/api/v1/requests/${id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(why ? { reason: why } : {}),
      })
      if (res.ok) {
        removeLocally(id)
        return true
      }
      const data = await res.json().catch(() => ({}))
      setError(errorMessage(data, `Failed to ${action} the request`))
      return false
    } catch {
      setError(`Failed to ${action} the request`)
      return false
    } finally {
      setActionLoading(null)
    }
  }

  async function confirmPending() {
    if (!pending || !reason.trim()) return
    if (await send(pending.id, pending.action, reason.trim())) {
      setPending(null)
      setReason('')
    }
  }

  const formatDate = (dateString: string) => {
    const date = new Date(dateString)
    const now = new Date()
    const diffMs = now.getTime() - date.getTime()
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60))
    if (diffHours < 1) return 'Just now'
    if (diffHours < 24) return `${diffHours}h ago`
    const diffDays = Math.floor(diffHours / 24)
    if (diffDays < 7) return `${diffDays}d ago`
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  }

  const getFormSummary = (formData: Record<string, any>, shown: Record<string, string> = {}) => {
    const entries = Object.entries(formData || {}).filter(([, v]) => v !== null && v !== undefined && v !== '')
    return entries.slice(0, 3).map(([key, value]) => {
      const name = shown[key] ? key.replace(/_id$/, '') : key
      const label = name.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
      return `${label}: ${shown[key] ?? value}`
    }).join(' | ')
  }

  function card(approval: PendingApproval, override: boolean) {
    const formData = typeof approval.form_responses === 'string'
      ? JSON.parse(approval.form_responses)
      : approval.form_responses || {}
    const isActioning = actionLoading === approval.id
    return (
      <div
        key={approval.id}
        className="bg-slate-800 rounded-lg border border-slate-700 p-5 hover:border-slate-600 transition-colors"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-3 flex-wrap">
              <Link
                href={`/portal/requests/${approval.id}`}
                className="text-lg font-semibold text-slate-100 hover:text-brand-400"
              >
                {approval.item_name}
              </Link>
              <span className="text-xs text-slate-500">REQ-{approval.request_number}</span>
              {approval.decided_as === 'manager' && <Badge tone="brand">You are their manager</Badge>}
              {approval.decided_as === 'owner' && <Badge tone="brand">You own this</Badge>}
              {approval.decided_as === 'it' && <Badge tone="blue">IT approves</Badge>}
              {approval.decided_as === 'stand_in' && <Badge tone="purple">Stand-in for {approval.approver_name || 'the approver'}</Badge>}
              {override && <Badge tone="amber">Waiting for {approval.approver_name || 'the approver'}</Badge>}
            </div>

            <div className="flex items-center gap-4 mt-2 text-sm flex-wrap">
              <span className="text-slate-300">{approval.requester_name?.trim() || '—'}</span>
              {approval.requester_department && (
                <span className="text-slate-500">({approval.requester_department})</span>
              )}
              <span className="text-slate-500">{formatDate(approval.submitted_at)}</span>
              {approval.application_name && (
                <span className="text-slate-500">{approval.application_name}{approval.service_name && approval.service_name !== approval.application_name ? ` (${approval.service_name})` : ''}</span>
              )}
              {approval.total_cost != null && approval.total_cost > 0 && (
                <span className="text-amber-400">${Number(approval.total_cost).toFixed(2)}</span>
              )}
            </div>

            {Object.keys(formData).length > 0 && (
              <p className="text-sm text-slate-400 mt-2 truncate">
                {getFormSummary(formData, approval.form_display)}
              </p>
            )}

            <p className="text-xs text-slate-400 mt-2">{approval.step_kind_label}: {approval.why}</p>

            {approval.already_holds_message && (
              <p role="status" className="text-sm text-amber-300 mt-2">{approval.already_holds_message}</p>
            )}

            {approval.justification && (
              <div className="mt-3 pl-3 border-l-2 border-slate-600">
                <p className="text-sm text-slate-300 italic">&ldquo;{approval.justification}&rdquo;</p>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            <Button
              size="sm"
              isLoading={isActioning}
              disabled={isActioning}
              onClick={() => override
                ? setPending({ id: approval.id, name: approval.item_name, action: 'approve', override: approval.override })
                : send(approval.id, 'approve')}
            >
              {override ? 'Approve in their place' : 'Approve'}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={isActioning}
              onClick={() => setPending({ id: approval.id, name: approval.item_name, action: 'reject', override: override ? approval.override : null })}
            >
              Reject
            </Button>
          </div>
        </div>
      </div>
    )
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-brand-500 border-t-transparent"></div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-100">Pending Approvals</h1>
        <p className="text-slate-400 mt-1">
          {approvals.length === 0
            ? 'No requests awaiting your approval'
            : `${approvals.length} request${approvals.length !== 1 ? 's' : ''} awaiting your approval`}
        </p>
      </div>

      {error && !pending && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-3 text-sm text-red-400">{error}</div>
      )}

      {approvals.length === 0 ? (
        <div className="bg-slate-800 rounded-lg border border-slate-700 p-12 text-center">
          <h3 className="text-sm font-medium text-slate-300">All caught up</h3>
          <p className="mt-1 text-sm text-slate-500">No pending approvals at this time.</p>
        </div>
      ) : (
        <div className="space-y-4">{approvals.map(a => card(a, false))}</div>
      )}

      {waiting.length > 0 && (
        <div className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">Waiting for someone else</h2>
            <p className="text-sm text-slate-400 mt-1">
              The requester&apos;s manager or the owner decides these. As IT you can decide one in their place, for
              example when they are away and have no stand-in; you give a reason and it is recorded in the audit log.
            </p>
          </div>
          {waiting.map(a => card(a, true))}
        </div>
      )}

      <Modal
        open={pending !== null}
        onClose={() => { setPending(null); setReason(''); setError('') }}
        size="sm"
      >
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">
            {pending?.override
              ? (pending.action === 'reject' ? 'Reject in their place' : 'Approve in their place')
              : 'Reject request'}
          </h2>
          <p className="text-sm text-slate-400 mt-1">{pending?.name}</p>
        </Modal.Header>
        <Modal.Body>
          {pending?.override && (
            <div role="alert" className="text-sm text-amber-300 mb-3 space-y-1 bg-amber-500/10 border border-amber-500/20 rounded-lg p-3">
              <p>You decide in place of <strong>{pending.override.inPlaceOf}</strong>. It is recorded as IT in their place.</p>
              <p>This skips: {pending.override.skips.join(', ')}.</p>
              {pending.action === 'approve' && <p>Then: {pending.override.then}</p>}
              {pending.override.costs.length > 0 && <p>Cost: {pending.override.costs.join('; ')}</p>}
            </div>
          )}
          <label htmlFor="decision-reason" className="block text-sm font-medium text-slate-300 mb-1">
            Reason <span className="text-red-400">*</span>
          </label>
          <textarea
            id="decision-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            className="w-full px-3 py-2 bg-slate-900 border border-slate-600 rounded-lg text-slate-200 focus:outline-none focus:border-brand-500"
            rows={3}
            placeholder={pending?.override ? 'Why are you deciding in their place?' : 'Why is this request rejected?'}
            autoFocus
          />
          {error && <p className="text-sm text-red-400 mt-2">{error}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => { setPending(null); setReason(''); setError('') }}>
            Cancel
          </Button>
          <Button
            variant={pending?.action === 'reject' ? 'danger' : 'primary'}
            onClick={confirmPending}
            disabled={!reason.trim() || actionLoading !== null}
            isLoading={actionLoading !== null}
          >
            {pending?.action === 'reject' ? 'Reject request' : 'Approve'}
          </Button>
        </Modal.Footer>
      </Modal>
    </div>
  )
}
