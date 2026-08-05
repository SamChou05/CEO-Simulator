import { useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { Panel, Project } from '../types'
import { useShortcutStorage } from './shortcutStorage'
import { unique } from './taskReceipt'
import './shortcut.css'

function checkouts(p: Project) {
  if (!p.id || p.demo || !p.cwd) return []
  const paths = new Map<string, string[]>([[p.cwd, []]])
  for (const worker of p.workers) {
    if (worker.archived) continue
    const path = worker.cwd || p.cwd
    const names = paths.get(path) ?? []
    names.push(worker.name)
    paths.set(path, names)
  }
  return Array.from(paths, ([path, names]) => ({
    path,
    label: path === p.cwd ? 'Project' : names.join(', '),
    key: 'relay:preview:server:v1:' + JSON.stringify([p.id, p.cwd, path]),
  }))
}

type Choice = { key: string; worker?: string; since: number }
type Props = {
  p: Project
  worker?: string
  terminalCheckout?: Panel['terminalCheckout']
  revision: number
  manualUrl?: string
  disabled: boolean
  useAddress: (url: string) => void
}

export function CheckoutShortcut({
  p,
  worker,
  terminalCheckout,
  revision,
  manualUrl,
  disabled,
  useAddress,
}: Props) {
  const paths = checkouts(p)
  // A worker suggestion follows only the original worker and path. Once the
  // user picks a path, another active worker can keep that checkout available.
  const suggested = worker ? unique(p.workers, worker) : undefined
  const initialPath = worker ? suggested && !suggested.archived && (suggested.cwd || p.cwd) : p.cwd
  const [choice, choose] = useState<Choice | undefined>(() => {
    // Preview can mount after the worker or project has moved.
    if (terminalCheckout && (terminalCheckout.root !== p.cwd || terminalCheckout.cwd !== initialPath)) return
    const initial = paths.find((row) => row.path === initialPath)
    if (initial) return { key: initial.key, worker: worker ?? '', since: revision }
  })
  const checkout = paths.find((row) => row.key === choice?.key)
  const moved =
    choice?.worker !== undefined && (choice.worker !== (worker ?? '') || initialPath !== checkout?.path)
  if (choice && (!checkout || moved)) choose(undefined)
  else if (choice && disabled && revision !== choice.since) choose({ ...choice, since: revision })

  // Switching checkout must never make an already-open frame eligible for saving.
  const key = disabled ? '' : (checkout?.key ?? '')
  const shortcut = useShortcutStorage(
    key,
    key && choice?.since !== revision ? manualUrl : undefined,
    revision,
  )
  if (!paths.length || disabled) return null
  const { saved, origin, pending, warning, invalid, canSave } = shortcut
  function fill() {
    const address = shortcut.useUrl()
    if (address) useAddress(address)
  }

  return (
    <details className="pv-shortcut" open={terminalCheckout ? true : undefined}>
      <summary>
        <ChevronRight size={14} />
        <span>Checkout shortcut</span>
        {saved && <bdi>{saved}</bdi>}
      </summary>
      <div className="pv-shortcut-body">
        <label className="pv-shortcut-picker">
          <span aria-hidden="true">
            {checkout ? (
              <>
                <strong>{checkout.label}</strong> · <bdi>{checkout.path}</bdi>
              </>
            ) : (
              'Choose a checkout'
            )}
          </span>
          <ChevronDown size={14} />
          <select
            aria-label="Checkout"
            value={checkout?.key ?? ''}
            onChange={(e) => choose({ key: e.target.value, since: revision })}
          >
            {!checkout && (
              <option value="" disabled>
                Choose a checkout
              </option>
            )}
            {paths.map((row) => (
              <option key={row.key} value={row.key}>
                {row.label} · {row.path}
              </option>
            ))}
          </select>
        </label>
        <div className="pv-shortcut-actions">
          {(saved || invalid) && (
            <div className="pv-row">
              <bdi>
                {canSave && saved && <small>Saved</small>}
                {saved || 'Invalid shortcut'}
              </bdi>
              {saved && (
                <button type="button" className="btn" disabled={pending} onClick={fill}>
                  Use URL
                </button>
              )}
              <button type="button" className="pv-text-button" disabled={pending} onClick={shortcut.forget}>
                Forget
              </button>
            </div>
          )}
          {canSave && !invalid && (
            <div className="pv-row">
              <bdi>
                {saved && <small>New</small>}
                {origin}
              </bdi>
              <button type="button" className="btn" onClick={shortcut.save}>
                {saved ? 'Replace' : 'Remember server'}
              </button>
            </div>
          )}
          {!checkout && (
            <p role="status">
              {terminalCheckout
                ? 'Terminal checkout changed. Choose a checkout to continue.'
                : 'Checkout unavailable. Choose an active path.'}
            </p>
          )}
          {pending && <p role="status">Updating shortcut…</p>}
          {warning && <p role="status">{warning}</p>}
          {checkout && !saved && !invalid && !canSave && !warning && !pending && (
            <p>Load an address, then choose Remember server.</p>
          )}
        </div>
      </div>
      <p>
        Shortcuts save only the server address. Bookmarks and checks keep full URLs. Relay can’t tell which
        checkout is running.
      </p>
    </details>
  )
}
