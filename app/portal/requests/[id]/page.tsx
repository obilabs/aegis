'use client'

import { useState, useEffect, use } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Modal } from '@/components/ui/Modal'
import { DEVICE_LICENSES_NOT_REQUESTED, isFull, seatsLabel, type HeldSeat, type SeatLimit } from '@/lib/services-display'

interface RequestDetail {
  id: string
  request_number: number
  status: string
  priority: string
  form_responses: Record<string, any>
  justification: string | null
  quantity: number | null
  submitted_at: string
  approved_at: string | null
  rejected_at: string | null
  fulfilled_at: string | null
  cancelled_at: string | null
  rejection_reason: string | null
  fulfillment_notes: string | null
  ticket_id: string | null
  total_cost: number | null
  item_name: string
  item_slug: string
  item_description: string | null
  item_icon: string | null
  requires_approval: boolean
  request_form: any[]
  estimated_fulfillment_days: number | null
  requester_name: string
  requester_email: string | null
  requester_department: string | null
  requester_title: string | null
  approved_by_name: string | null
  rejected_by_name: string | null
  cancel_reason: string | null
  cancelled_by_name: string | null
  application_name: string | null
  service_name: string | null
  approval_chain_label: string
  approval_chain_is_default: boolean
  /** The waiting step: who actually decides it and why (recorded when it started). */
  waiting_step: { step_order: number | null; kind: string | null; kind_label: string; approver_name: string | null; why: string } | null
  steps: ApprovalStep[]
  is_requester: boolean
  can_decide: boolean
  decide_as: string | null
  can_cancel: boolean
  service_id: string | null
  /** Answers shown by name (an application field stores the id). */
  form_display: Record<string, string>
  held_seats: HeldSeat[]
  already_holds_message: string | null
  can_give_seat: boolean
  seat_options: { id: string; name: string; seat_limit: SeatLimit; seat_count: number | null; seats_used: number }[]
  /** Active device licenses of the service, not offered here (requests are by person). */
  seat_device_licenses: number
  license_id: string | null
  seat_license_name: string | null
  seat_given_at: string | null
  seat_given_by_name: string | null
}

interface ApprovalStep {
  step_order: number | null
  kind: string | null
  kind_label: string
  approver_name: string | null
  why: string
  decision: 'approved' | 'rejected' | 'cancelled' | null
  decided_at: string | null
  decided_as: string | null
  decided_as_label: string | null
  decided_by_name: string | null
  delegated_from_name: string | null
  notes: string | null
  started_at: string
}

/** How a decided step reads: who decided, and in whose place. */
function stepDecisionText(st: ApprovalStep): string {
  const by = st.decided_by_name || 'someone'
  if (st.decision === 'cancelled') return `Cancelled by ${by}`
  const verb = st.decision === 'approved' ? 'Approved' : 'Rejected'
  if (st.decided_as === 'stand_in') return `${verb} by ${by} as stand-in for ${st.delegated_from_name || st.approver_name || 'the approver'}`
  if (st.decided_as === 'it_override' || st.decided_as === 'admin_override') {
    return `${verb} by ${by} (IT) in place of ${st.approver_name || 'the approver'}`
  }
  return `${verb} by ${by}`
}

const statusConfig: Record<string, { color: string; label: string; bg: string }> = {
  pending_approval: { color: 'text-amber-400', label: 'Pending Approval', bg: 'bg-amber-500/20' },
  approved: { color: 'text-blue-400', label: 'Approved', bg: 'bg-blue-500/20' },
  rejected: { color: 'text-red-400', label: 'Rejected', bg: 'bg-red-500/20' },
  fulfilled: { color: 'text-brand-400', label: 'Fulfilled', bg: 'bg-brand-500/20' },
  cancelled: { color: 'text-slate-400', label: 'Cancelled', bg: 'bg-slate-500/20' },
}

export default function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params)
  const [request, setRequest] = useState<RequestDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelError, setCancelError] = useState('')
  const [seatLicense, setSeatLicense] = useState('')
  const [seatConfirm, setSeatConfirm] = useState<string | null>(null)
  const [seatError, setSeatError] = useState('')
  const [seatNotice, setSeatNotice] = useState('')
  const [givingSeat, setGivingSeat] = useState(false)

  async function giveSeat(confirmNoFreeSeat: boolean) {
    if (!seatLicense) {
      setSeatError('Choose a license')
      return
    }
    setGivingSeat(true)
    setSeatError('')
    try {
      const res = await fetch(`/api/portal/requests/${id}/seat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ license_id: seatLicense, confirm_no_free_seat: confirmNoFreeSeat }),
      })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setSeatConfirm(null)
        setSeatNotice(`Seat given on ${data.license_name} (${data.seats}).`)
        fetchRequest()
      } else if (data.needs_confirm) {
        setSeatConfirm(data.error)
      } else {
        setSeatConfirm(null)
        setSeatError(data.error || 'Failed to give a seat')
      }
    } catch {
      setSeatError('Failed to give a seat')
    } finally {
      setGivingSeat(false)
    }
  }

  useEffect(() => {
    fetchRequest()
  }, [id])

  async function fetchRequest() {
    try {
      const res = await fetch(`/api/portal/requests/${id}`)
      if (!res.ok) {
        setError(res.status === 404 ? 'Request not found' : 'Failed to load request')
        return
      }
      const data = await res.json()
      if (typeof data.form_responses === 'string') {
        data.form_responses = JSON.parse(data.form_responses)
      }
      setRequest(data)
    } catch {
      setError('Failed to load request')
    } finally {
      setLoading(false)
    }
  }

  async function handleCancel() {
    if (!cancelReason.trim()) return
    setCancelling(true)
    setCancelError('')
    try {
      const res = await fetch(`/api/portal/requests/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', reason: cancelReason.trim() }),
      })
      if (res.ok) {
        setCancelOpen(false)
        setCancelReason('')
        fetchRequest()
      } else {
        const data = await res.json().catch(() => ({}))
        setCancelError(data.error || 'Failed to cancel the request')
      }
    } catch {
      setCancelError('Failed to cancel the request')
    } finally {
      setCancelling(false)
    }
  }

  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleString('en-US', {
      month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit',
    })
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-2 border-brand-500 border-t-transparent"></div>
      </div>
    )
  }

  if (error || !request) {
    return (
      <div className="text-center py-12">
        <h2 className="text-xl font-semibold text-slate-300">{error || 'Request not found'}</h2>
        <Link href="/portal/requests" className="text-brand-400 hover:text-brand-300 mt-2 inline-block">
          Back to Requests
        </Link>
      </div>
    )
  }

  const sc = statusConfig[request.status] || { color: 'text-slate-400', label: request.status, bg: 'bg-slate-500/20' }
  const formData = request.form_responses || {}
  const formFields = (typeof request.request_form === 'string'
    ? JSON.parse(request.request_form)
    : request.request_form) || []

  // Build timeline events
  const timeline: { label: string; date: string; detail?: string; color: string }[] = [
    { label: 'Submitted', date: request.submitted_at, color: 'bg-blue-500' },
  ]

  // Each approval step: who was asked and why, then who decided and how.
  for (const st of request.steps) {
    timeline.push({
      label: `${st.kind_label}${st.approver_name ? `: ${st.approver_name}` : ''}`,
      date: st.started_at,
      detail: st.why,
      color: 'bg-amber-500',
    })
    if (st.decision && st.decided_at && st.decision !== 'cancelled') {
      timeline.push({
        label: stepDecisionText(st),
        date: st.decided_at,
        detail: st.notes || undefined,
        color: st.decision === 'approved' ? 'bg-brand-500' : 'bg-red-500',
      })
    }
  }
  if (request.approved_at) {
    timeline.push({
      label: 'Approved',
      date: request.approved_at,
      detail: request.steps.length === 0 ? 'No approval needed' : undefined,
      color: 'bg-brand-500',
    })
  }
  if (request.rejected_at) {
    timeline.push({
      label: 'Rejected',
      date: request.rejected_at,
      detail: request.rejected_by_name ? `by ${request.rejected_by_name}` : undefined,
      color: 'bg-red-500',
    })
  }
  if (request.fulfilled_at) {
    timeline.push({ label: 'Fulfilled', date: request.fulfilled_at, color: 'bg-brand-500' })
  }
  if (request.cancelled_at) {
    timeline.push({
      label: `Cancelled${request.cancelled_by_name ? ` by ${request.cancelled_by_name}` : ''}`,
      date: request.cancelled_at,
      detail: request.cancel_reason || undefined,
      color: 'bg-slate-500',
    })
  }
  timeline.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      {/* Breadcrumb */}
      <div className="flex items-center gap-2 text-sm text-slate-400">
        <Link href="/portal/requests" className="hover:text-brand-400">Requests</Link>
        <span>/</span>
        <span className="text-slate-200">REQ-{request.request_number}</span>
      </div>

      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-100">{request.item_name}</h1>
          <p className="text-slate-400 mt-1">Request #{request.request_number}</p>
          {request.application_name && (
            <p className="text-sm text-slate-400 mt-1">
              Application: <span className="text-slate-200">{request.application_name}</span>
              {request.service_name && <> on <span className="text-slate-200">{request.service_name}</span></>}
            </p>
          )}
        </div>
        <span className={`px-3 py-1.5 rounded-full text-sm font-medium ${sc.color} ${sc.bg}`}>
          {sc.label}
        </span>
      </div>

      {request.already_holds_message && (
        <div role="status" className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-4 text-sm text-amber-300">
          {request.already_holds_message}
        </div>
      )}

      {request.license_id && (
        <div className="bg-slate-800 rounded-lg border border-slate-700 p-4 text-sm text-slate-300">
          Seat given on <span className="text-slate-100">{request.seat_license_name}</span>
          {request.service_name ? ` (${request.service_name})` : ''}
          {request.seat_given_by_name ? ` by ${request.seat_given_by_name}` : ''}
          {request.seat_given_at ? `, ${formatDate(request.seat_given_at)}` : ''}.
        </div>
      )}

      {seatNotice && !request.can_give_seat && (
        <div role="status" className="text-sm text-brand-400">{seatNotice}</div>
      )}

      {request.can_give_seat && (
        <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
          <h2 className="text-lg font-semibold text-slate-100">Give a seat</h2>
          <p className="text-sm text-slate-400 mt-1 mb-4">
            Choose the license of {request.service_name} to give {request.requester_name.trim() || 'the requester'} a seat on.
          </p>
          {request.seat_options.length === 0 ? (
            <p className="text-sm text-slate-400">
              {request.seat_device_licenses > 0
                ? `${request.service_name} has only device licenses. ${DEVICE_LICENSES_NOT_REQUESTED}.`
                : <>{request.service_name} has no active licenses. Add one in Settings &gt; Services.</>}
            </p>
          ) : (
            <fieldset className="space-y-2">
              <legend className="sr-only">License</legend>
              {request.seat_options.map(l => {
                return (
                  <label key={l.id} className="flex items-center gap-3 text-sm text-slate-200">
                    <input
                      type="radio"
                      name="seat-license"
                      value={l.id}
                      checked={seatLicense === l.id}
                      onChange={() => { setSeatLicense(l.id); setSeatConfirm(null); setSeatError('') }}
                    />
                    <span>{l.name}</span>
                    <span className="text-slate-400">{seatsLabel(l)}</span>
                    {isFull(l) && <Badge tone="amber">Full</Badge>}
                    {request.held_seats.some(h => h.license_id === l.id) && <Badge tone="slate">Already holds</Badge>}
                  </label>
                )
              })}
            </fieldset>
          )}
          {seatConfirm && (
            <div role="alert" className="mt-4 bg-amber-500/10 border border-amber-500/20 rounded-lg p-3 text-sm text-amber-300">
              <p>{seatConfirm}</p>
              <div className="flex gap-2 mt-3">
                <Button size="sm" onClick={() => giveSeat(true)} isLoading={givingSeat}>Give it anyway</Button>
                <Button size="sm" variant="secondary" onClick={() => setSeatConfirm(null)}>Choose another</Button>
              </div>
            </div>
          )}
          {seatError && <p role="alert" className="mt-3 text-sm text-red-400">{seatError}</p>}
          {!seatConfirm && request.seat_options.length > 0 && (
            <div className="mt-4">
              <Button onClick={() => giveSeat(false)} isLoading={givingSeat} disabled={!seatLicense}>Give a seat</Button>
            </div>
          )}
        </div>
      )}

      {/* Status-specific info banners */}
      {request.status === 'pending_approval' && (
        <div className="bg-amber-500/10 border border-amber-500/20 rounded-lg p-4 flex items-center gap-3">
          <svg className="h-5 w-5 text-amber-400 flex-shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
          </svg>
          <div className="flex-1">
            <p className="text-sm font-medium text-amber-400">
              {request.waiting_step
                ? (request.waiting_step.kind === 'it'
                  ? 'Waiting for IT'
                  : `Waiting for ${request.waiting_step.approver_name} (${request.waiting_step.kind_label.toLowerCase()})`)
                : 'Awaiting approval'}
            </p>
            {request.waiting_step && <p className="text-xs text-slate-300">{request.waiting_step.why}</p>}
            <p className="text-xs text-slate-500">
              Who approves {request.service_name || 'this'}: {request.approval_chain_label}
              {request.approval_chain_is_default ? ' (organization default)' : ''}.
            </p>
            {request.can_decide && (
              <Link href="/portal/requests/approvals" className="text-xs text-amber-400 hover:underline">
                Decide in Approvals
              </Link>
            )}
          </div>
          {request.can_cancel && (
            <Button variant="ghost" size="sm" onClick={() => { setCancelOpen(true); setCancelError('') }}>
              Cancel request
            </Button>
          )}
        </div>
      )}

      {request.status === 'cancelled' && (
        <div className="bg-slate-800 rounded-lg border border-slate-700 p-4">
          <p className="text-sm font-medium text-slate-300">
            Cancelled{request.cancelled_by_name ? ` by ${request.cancelled_by_name}` : ''}
          </p>
          {request.cancel_reason && <p className="text-sm text-slate-400 mt-1">{request.cancel_reason}</p>}
        </div>
      )}

      {request.status === 'rejected' && request.rejection_reason && (
        <div className="bg-red-500/10 border border-red-500/20 rounded-lg p-4">
          <p className="text-sm font-medium text-red-400">Rejection Reason</p>
          <p className="text-sm text-slate-300 mt-1">{request.rejection_reason}</p>
          {request.rejected_by_name && (
            <p className="text-xs text-slate-500 mt-2">Rejected by {request.rejected_by_name}</p>
          )}
        </div>
      )}

      {request.status === 'approved' && request.ticket_id && (
        <div className="bg-blue-500/10 border border-blue-500/20 rounded-lg p-4 flex items-center justify-between">
          <div>
            <p className="text-sm font-medium text-blue-400">Fulfillment in Progress</p>
            <p className="text-xs text-slate-400">A ticket has been created to fulfill this request.</p>
          </div>
          <Link
            href={`/portal/tickets/${request.ticket_id}`}
            className="px-3 py-1.5 text-sm bg-blue-600 hover:bg-blue-500 text-white rounded-lg"
          >
            View Ticket
          </Link>
        </div>
      )}

      {/* Form Responses */}
      <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-slate-100 mb-4">Request Details</h2>
        <dl className="space-y-4">
          {formFields.map((field: any) => {
            const value = formData[field.name]
            if (value === null || value === undefined || value === '') return null
            return (
              <div key={field.name}>
                <dt className="text-sm font-medium text-slate-400">{field.label || field.name}</dt>
                <dd className="text-sm text-slate-200 mt-0.5">
                  {request.form_display?.[field.name] ?? (typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value))}
                </dd>
              </div>
            )
          })}

          {/* Show any form values not in the field definitions */}
          {Object.entries(formData)
            .filter(([key]) => !formFields.some((f: any) => f.name === key))
            .map(([key, value]) => {
              if (value === null || value === undefined || value === '') return null
              const label = key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())
              return (
                <div key={key}>
                  <dt className="text-sm font-medium text-slate-400">{label}</dt>
                  <dd className="text-sm text-slate-200 mt-0.5">{String(value)}</dd>
                </div>
              )
            })}

          {request.justification && (
            <div>
              <dt className="text-sm font-medium text-slate-400">Business Justification</dt>
              <dd className="text-sm text-slate-200 mt-0.5">{request.justification}</dd>
            </div>
          )}

          {request.total_cost != null && request.total_cost > 0 && (
            <div>
              <dt className="text-sm font-medium text-slate-400">Estimated Cost</dt>
              <dd className="text-sm text-slate-200 mt-0.5">${request.total_cost.toFixed(2)}</dd>
            </div>
          )}
        </dl>
      </div>

      {/* Requester Info */}
      <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-slate-100 mb-4">Requester</h2>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm text-slate-400">Name</p>
            <p className="text-sm text-slate-200">{request.requester_name || '—'}</p>
          </div>
          <div>
            <p className="text-sm text-slate-400">Email</p>
            <p className="text-sm text-slate-200">{request.requester_email || '—'}</p>
          </div>
          {request.requester_department && (
            <div>
              <p className="text-sm text-slate-400">Department</p>
              <p className="text-sm text-slate-200">{request.requester_department}</p>
            </div>
          )}
          {request.requester_title && (
            <div>
              <p className="text-sm text-slate-400">Title</p>
              <p className="text-sm text-slate-200">{request.requester_title}</p>
            </div>
          )}
        </div>
      </div>

      {/* Timeline */}
      <div className="bg-slate-800 rounded-lg border border-slate-700 p-6">
        <h2 className="text-lg font-semibold text-slate-100 mb-4">Timeline</h2>
        <div className="space-y-4">
          {timeline.map((event, i) => (
            <div key={i} className="flex items-start gap-3">
              <div className="flex flex-col items-center">
                <div className={`h-3 w-3 rounded-full ${event.color} mt-0.5`} />
                {i < timeline.length - 1 && (
                  <div className="w-0.5 h-8 bg-slate-700 mt-1" />
                )}
              </div>
              <div>
                <p className="text-sm font-medium text-slate-200">{event.label}</p>
                <p className="text-xs text-slate-500">
                  {formatDate(event.date)}
                  {event.detail && ` — ${event.detail}`}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Meta */}
      <div className="flex items-center gap-4 text-sm text-slate-500">
        {request.item_description && (
          <span title={request.item_description}>Catalog: {request.item_name}</span>
        )}
        {request.estimated_fulfillment_days && (
          <span>Est. fulfillment: ~{request.estimated_fulfillment_days} days</span>
        )}
      </div>

      <Modal open={cancelOpen} onClose={() => { setCancelOpen(false); setCancelError('') }} size="sm">
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">Cancel request</h2>
          <p className="text-sm text-slate-400 mt-1">REQ-{request.request_number} {request.item_name}</p>
        </Modal.Header>
        <Modal.Body>
          <label htmlFor="cancel-reason" className="block text-sm font-medium text-slate-300 mb-1">
            Reason <span className="text-red-400">*</span>
          </label>
          <textarea
            id="cancel-reason"
            value={cancelReason}
            onChange={e => setCancelReason(e.target.value)}
            className="w-full px-3 py-2 bg-slate-900 border border-slate-600 rounded-lg text-slate-200 focus:outline-none focus:border-brand-500"
            rows={3}
            placeholder="Why is this request cancelled?"
            autoFocus
          />
          <p className="text-xs text-slate-500 mt-2">The reason is shown on the request and recorded in the audit log.</p>
          {cancelError && <p role="alert" className="text-sm text-red-400 mt-2">{cancelError}</p>}
        </Modal.Body>
        <Modal.Footer>
          <Button variant="ghost" onClick={() => { setCancelOpen(false); setCancelError('') }}>Keep it</Button>
          <Button variant="danger" onClick={handleCancel} isLoading={cancelling} disabled={!cancelReason.trim() || cancelling}>
            Cancel request
          </Button>
        </Modal.Footer>
      </Modal>

      {/* Back */}
      <div className="pt-2">
        <Link href="/portal/requests" className="text-sm text-slate-400 hover:text-brand-400">
          &larr; Back to Requests
        </Link>
      </div>
    </div>
  )
}
