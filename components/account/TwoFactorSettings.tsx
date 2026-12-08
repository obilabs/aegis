'use client'

/**
 * My Account → Two-factor authentication: the authenticator app (turn on with
 * a QR code, backup codes, turn off) and passkeys (add, list, remove). The
 * same parts, order and words as Helios's My Account.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import { FingerPrintIcon, PlusIcon, TrashIcon } from '@heroicons/react/24/outline'
import { authClient } from '@/lib/auth-client'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'

type Step = 'password' | 'scan' | 'codes' | 'turn-off'

interface PasskeyRow {
  id: string
  name?: string | null
  createdAt?: string | Date | null
}

const INPUT =
  'w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-200 ' +
  'focus:outline-none focus:ring-2 focus:ring-brand-500/50 sm:text-sm'

function message(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' && err.message) {
    return err.message
  }
  return fallback
}

export function TwoFactorSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [step, setStep] = useState<Step | null>(null)
  // Keeps the dialog's title steady while it closes.
  const lastStep = useRef<Step>('password')
  if (step) lastStep.current = step

  const [password, setPassword] = useState('')
  const [totpURI, setTotpURI] = useState('')
  const [code, setCode] = useState('')
  const [backupCodes, setBackupCodes] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [passkeys, setPasskeys] = useState<PasskeyRow[] | null>(null)
  const [addingPasskey, setAddingPasskey] = useState(false)
  const [passkeyName, setPasskeyName] = useState('')
  const [passkeyError, setPasskeyError] = useState('')

  // Read past the five-minute session cookie cache, so the status is right
  // straight after a change and after a reload.
  const loadStatus = useCallback(async () => {
    const res = await authClient.getSession({ query: { disableCookieCache: true } })
    const user = res.data?.user as { twoFactorEnabled?: boolean | null } | undefined
    setEnabled(!!user?.twoFactorEnabled)
  }, [])

  const loadPasskeys = useCallback(async () => {
    const res = await authClient.passkey.listUserPasskeys()
    setPasskeys(res.error ? [] : ((res.data as PasskeyRow[] | null) ?? []))
  }, [])

  useEffect(() => {
    loadStatus().catch(() => setEnabled(false))
    loadPasskeys().catch(() => setPasskeys([]))
  }, [loadStatus, loadPasskeys])

  function open(next: Step) {
    setPassword('')
    setCode('')
    setError('')
    setStep(next)
  }

  function close() {
    setStep(null)
    setPassword('')
    setCode('')
    setTotpURI('')
    setBackupCodes([])
    setError('')
  }

  async function startTurnOn(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await authClient.twoFactor.enable({ password })
      if (res.error || !res.data) throw res.error
      if (!('totpURI' in res.data)) throw new Error('Two-factor did not return a setup code.')
      setTotpURI(res.data.totpURI)
      setBackupCodes(res.data.backupCodes)
      setPassword('')
      setStep('scan')
    } catch (err) {
      setError(message(err, 'That password is not right.'))
    } finally {
      setBusy(false)
    }
  }

  async function confirmCode(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await authClient.twoFactor.verifyTotp({ code })
      if (res.error) throw res.error
      setEnabled(true)
      setStep('codes')
    } catch (err) {
      setError(message(err, 'That code is not right. Check the time on your phone and try again.'))
    } finally {
      setBusy(false)
    }
  }

  async function turnOff(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const res = await authClient.twoFactor.disable({ password })
      if (res.error) throw res.error
      setEnabled(false)
      close()
    } catch (err) {
      setError(message(err, 'That password is not right.'))
    } finally {
      setBusy(false)
    }
  }

  async function addPasskey(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setPasskeyError('')
    try {
      const res = await authClient.passkey.addPasskey({ name: passkeyName.trim() || undefined })
      if (res?.error) throw res.error
      setAddingPasskey(false)
      setPasskeyName('')
      await loadPasskeys()
    } catch (err) {
      setPasskeyError(message(err, 'The passkey was not added. Your device may have cancelled it.'))
    } finally {
      setBusy(false)
    }
  }

  async function removePasskey(id: string) {
    setPasskeyError('')
    const res = await authClient.passkey.deletePasskey({ id })
    if (res.error) {
      setPasskeyError(message(res.error, 'The passkey was not removed.'))
      return
    }
    await loadPasskeys()
  }

  const secret = totpURI ? new URL(totpURI.replace('otpauth://', 'http://x/')).searchParams.get('secret') : null
  const titles: Record<Step, string> = {
    password: 'Turn on two-factor authentication',
    scan: 'Scan the code',
    codes: 'Save your backup codes',
    'turn-off': 'Turn off two-factor authentication',
  }

  return (
    <section className="two-factor bg-slate-900 border border-slate-800 rounded-xl p-6 space-y-6">
      <h2 className="text-sm font-semibold text-slate-200">Two-factor authentication</h2>

      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium text-slate-200">Authenticator app</h3>
            {enabled !== null && (
              <Badge tone={enabled ? 'emerald' : 'slate'}>{enabled ? 'On' : 'Off'}</Badge>
            )}
          </div>
          <p className="text-xs text-slate-400 mt-1">
            After your password, sign-in asks for a six-digit code from an app on your phone.
          </p>
        </div>
        {enabled !== null &&
          (enabled ? (
            <Button variant="secondary" size="sm" onClick={() => open('turn-off')}>
              Turn off
            </Button>
          ) : (
            <Button size="sm" onClick={() => open('password')}>
              Turn on
            </Button>
          ))}
      </div>

      <div className="border-t border-slate-800 pt-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-sm font-medium text-slate-200">Passkeys</h3>
            <p className="text-xs text-slate-400 mt-1">
              Sign in with your fingerprint, face, device PIN or a security key, without a password.
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            leftIcon={<PlusIcon className="h-4 w-4" />}
            onClick={() => {
              setPasskeyName('')
              setPasskeyError('')
              setAddingPasskey(true)
            }}
          >
            Add a passkey
          </Button>
        </div>
        {passkeyError && !addingPasskey && <p className="text-sm text-red-400 mt-3">{passkeyError}</p>}
        {passkeys !== null &&
          (passkeys.length === 0 ? (
            <p className="text-sm text-slate-500 mt-4">No passkeys yet.</p>
          ) : (
            <ul className="two-factor-passkey-list mt-4 divide-y divide-slate-800">
              {passkeys.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-4 py-3">
                  <span className="flex items-center gap-2 text-sm text-slate-200">
                    <FingerPrintIcon className="h-4 w-4 text-slate-400" />
                    {p.name || 'Passkey'}
                    {p.createdAt && (
                      <span className="text-xs text-slate-500">
                        added {new Date(p.createdAt).toLocaleDateString()}
                      </span>
                    )}
                  </span>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Remove ${p.name || 'Passkey'}`}
                    leftIcon={<TrashIcon className="h-4 w-4" />}
                    onClick={() => removePasskey(p.id)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          ))}
      </div>

      <Modal open={step !== null} onClose={close} closeOnBackdrop={false}>
        <Modal.Header>
          <h2 className="text-lg font-semibold text-slate-100">{titles[step ?? lastStep.current]}</h2>
        </Modal.Header>

        {(step === 'password' || step === 'turn-off') && (
          <form onSubmit={step === 'password' ? startTurnOn : turnOff}>
            <Modal.Body className="space-y-3">
              <p className="text-sm text-slate-400">
                {step === 'password'
                  ? 'Enter your password to continue.'
                  : 'Enter your password. Sign-in will then ask only for your password.'}
              </p>
              <label htmlFor="tf-password" className="block text-sm text-slate-300">
                Password
              </label>
              <input
                id="tf-password"
                type="password"
                autoComplete="current-password"
                required
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className={INPUT}
              />
              {error && <p className="text-sm text-red-400">{error}</p>}
            </Modal.Body>
            <Modal.Footer>
              <Button type="button" variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" variant={step === 'turn-off' ? 'danger' : 'primary'} isLoading={busy}>
                {step === 'password' ? 'Continue' : 'Turn off'}
              </Button>
            </Modal.Footer>
          </form>
        )}

        {step === 'scan' && (
          <form onSubmit={confirmCode}>
            <Modal.Body className="space-y-4">
              <p className="text-sm text-slate-400">
                Scan this with an authenticator app (Google Authenticator, Microsoft Authenticator,
                1Password and others), then enter the six-digit code it shows.
              </p>
              <div className="flex justify-center">
                <div className="bg-white p-3 rounded-lg">
                  <QRCodeSVG value={totpURI} size={176} />
                </div>
              </div>
              {secret && (
                <p className="text-xs text-slate-500 text-center">
                  Can&apos;t scan it? Enter this key instead:{' '}
                  <code className="text-slate-300 break-all">{secret}</code>
                </p>
              )}
              <label htmlFor="tf-code" className="block text-sm text-slate-300">
                Code
              </label>
              <input
                id="tf-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                className={INPUT}
              />
              {error && <p className="text-sm text-red-400">{error}</p>}
            </Modal.Body>
            <Modal.Footer>
              <Button type="button" variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" isLoading={busy} disabled={code.length !== 6}>
                Turn on
              </Button>
            </Modal.Footer>
          </form>
        )}

        {step === 'codes' && (
          <>
            <Modal.Body className="space-y-4">
              <p className="text-sm text-emerald-400">Two-factor authentication is on.</p>
              <p className="text-sm text-slate-400">
                If you lose your phone, each of these codes signs you in once. Keep them somewhere
                safe; they are not shown again.
              </p>
              <div className="two-factor-codes grid grid-cols-2 gap-2 bg-slate-800 rounded-lg p-4">
                {backupCodes.map((c) => (
                  <code key={c} className="text-sm text-slate-200 font-mono">
                    {c}
                  </code>
                ))}
              </div>
            </Modal.Body>
            <Modal.Footer>
              <Button
                type="button"
                variant="secondary"
                onClick={() => navigator.clipboard?.writeText(backupCodes.join('\n')).catch(() => {})}
              >
                Copy
              </Button>
              <Button type="button" onClick={close}>
                Done
              </Button>
            </Modal.Footer>
          </>
        )}
      </Modal>

      <Modal open={addingPasskey} onClose={() => setAddingPasskey(false)} closeOnBackdrop={false}>
        <form onSubmit={addPasskey}>
          <Modal.Header>
            <h2 className="text-lg font-semibold text-slate-100">Add a passkey</h2>
          </Modal.Header>
          <Modal.Body className="space-y-3">
            <p className="text-sm text-slate-400">
              Give it a name you will recognize, then follow your device&apos;s prompt.
            </p>
            <label htmlFor="pk-name" className="block text-sm text-slate-300">
              Name
            </label>
            <input
              id="pk-name"
              maxLength={60}
              placeholder="Work laptop"
              autoFocus
              value={passkeyName}
              onChange={(e) => setPasskeyName(e.target.value)}
              className={INPUT}
            />
            {passkeyError && <p className="text-sm text-red-400">{passkeyError}</p>}
          </Modal.Body>
          <Modal.Footer>
            <Button type="button" variant="secondary" onClick={() => setAddingPasskey(false)}>
              Cancel
            </Button>
            <Button type="submit" isLoading={busy}>
              Add passkey
            </Button>
          </Modal.Footer>
        </form>
      </Modal>
    </section>
  )
}
