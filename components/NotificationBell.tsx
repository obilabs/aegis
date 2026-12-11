'use client'

/**
 * The in-app notifications of the signed-in user (lib/notifications.ts): a
 * bell in the portal header with the unread count, and a list of the latest
 * with a link to each. Opening one marks it read; "Mark all read" marks the
 * rest. Read again when the page changes and every minute.
 */
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'

interface Notice {
  id: string
  title: string | null
  message: string | null
  link: string | null
  is_read: boolean
  created_at: string
}

function BellIcon({ className }: { className?: string }) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor" className={className} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0" />
    </svg>
  )
}

function when(iso: string): string {
  const d = new Date(iso)
  const mins = Math.floor((Date.now() - d.getTime()) / 60000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export function NotificationBell() {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Notice[]>([])
  const [unread, setUnread] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const pathname = usePathname()

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/portal/notifications')
      if (!res.ok) return
      const data = await res.json()
      setItems(data.notifications || [])
      setUnread(data.unread || 0)
    } catch {
      // The bell stays as it was; the next read tries again.
    }
  }, [])

  useEffect(() => { load() }, [load, pathname])
  useEffect(() => {
    const t = setInterval(load, 60000)
    return () => clearInterval(t)
  }, [load])

  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function mark(body: { ids: string[] } | { all: true }) {
    const res = await fetch('/api/portal/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null)
    if (res?.ok) await load()
  }

  return (
    <div className="relative" ref={ref}>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => { setOpen(o => !o); if (!open) load() }}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
        title="Notifications"
        className="relative"
      >
        <BellIcon className="h-5 w-5" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 h-4 min-w-4 px-1 text-[10px] font-bold bg-amber-500 text-white rounded-full flex items-center justify-center">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </Button>
      {open && (
        <div className="absolute right-0 mt-2 w-80 bg-slate-800 rounded-lg shadow-2xl border border-slate-700 z-50 overflow-hidden">
          <div className="p-3 border-b border-slate-700 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-200">Notifications</h3>
            {unread > 0 && (
              <Button variant="ghost" size="sm" onClick={() => mark({ all: true })}>Mark all read</Button>
            )}
          </div>
          {items.length === 0 ? (
            <p className="p-4 text-sm text-slate-500">Nothing yet.</p>
          ) : (
            <ul className="max-h-96 overflow-y-auto divide-y divide-slate-700">
              {items.map(n => (
                <li key={n.id} className={n.is_read ? '' : 'bg-slate-700/40'}>
                  <Link
                    href={n.link || '#'}
                    onClick={() => { setOpen(false); if (!n.is_read) mark({ ids: [n.id] }) }}
                    className="block p-3 hover:bg-slate-700/70"
                  >
                    <p className={`text-sm ${n.is_read ? 'text-slate-300' : 'text-slate-100 font-medium'}`}>{n.title}</p>
                    {n.message && <p className="text-xs text-slate-400 mt-0.5">{n.message}</p>}
                    <p className="text-[11px] text-slate-500 mt-1">{when(n.created_at)}{n.is_read ? '' : ' · unread'}</p>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
