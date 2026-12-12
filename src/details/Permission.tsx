import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Maximize2, Minimize2 } from 'lucide-react'
import type { Issue, Worker } from '../types'
import { usePanel } from './context'
import './permission.css'

function turnGrant(i: Issue) {
  return 'permissions' in i && i.permissions != null
}

export function PermissionOrigin({ issue, worker }: { issue: Issue; worker?: Worker }) {
  const { p } = usePanel()
  const actor = issue.requestActor
  const name = actor?.name || worker?.name || issue.worker
  const role = actor?.role ?? worker?.role
  const project = actor?.project || p.name
  const checkout = actor?.checkout || worker?.cwd || p.cwd
  const turn = turnGrant(issue)
  const changed = name !== worker?.name || role !== worker?.role
  const origin = useRef<HTMLDivElement>(null)

  // New provider requests remount IssueBody. A changed description on the
  // same request must also take focus off either answer and reset the view.
  useLayoutEffect(() => {
    const modal = origin.current?.closest<HTMLElement>('.modal')
    if (!modal) return
    if (modal.contains(document.activeElement) && document.activeElement !== modal)
      origin.current?.focus({ preventScroll: true })
    modal.scrollTop = 0
  }, [issue.title, issue.reason, name, role, project, checkout, turn])

  return (
    <div className="rd-box permission-origin" ref={origin} tabIndex={-1}>
      {changed && (
        <div>
          Requested by <strong>{name}</strong>
          {role && ' · ' + role}
        </div>
      )}
      <div>
        <strong>{project}</strong>
        {p.demo && ' · Demo'}
      </div>
      {!p.demo && checkout && <code>{checkout}</code>}
    </div>
  )
}

export function PermissionDetails({ text }: { text: string }) {
  const id = useId()
  const body = useRef<HTMLPreElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflow, setOverflow] = useState(false)
  const lines = useMemo(() => (text.match(/\r\n?|\n/g)?.length ?? 0) + 1, [text])
  const long = lines > 5 || text.length > 210
  const canExpand = long && (overflow || expanded)
  const Icon = expanded ? Minimize2 : Maximize2

  useLayoutEffect(() => {
    setExpanded(false)
    if (body.current) body.current.scrollTop = 0
  }, [text])

  useLayoutEffect(() => {
    const view = body.current
    if (!long || expanded || !view) return
    const measure = () => setOverflow(view.scrollHeight > view.clientHeight + 1)
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    measure()
    return () => observer.disconnect()
  }, [long, expanded, text])

  return (
    <div className="permission-details" data-long={long}>
      {canExpand && (
        <div className="rd-inline rd-space">
          <span className="rd-muted">
            Request details ·{' '}
            {lines === 1 ? text.length.toLocaleString() + ' characters' : lines.toLocaleString() + ' lines'}
          </span>
          <button
            className="rd-link"
            type="button"
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            <Icon size={13} /> {expanded ? 'Collapse' : 'Expand'}
          </button>
        </div>
      )}
      <pre
        id={id}
        ref={body}
        tabIndex={canExpand ? 0 : undefined}
        role="region"
        aria-label="Permission details"
        aria-description={
          canExpand && !expanded ? 'Use Page Up or Page Down to review the request.' : undefined
        }
        data-scroll={long && !expanded}
        onKeyDown={(event) => {
          const { key, currentTarget: view } = event
          if (
            !canExpand ||
            expanded ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey ||
            (event.shiftKey && key !== ' ')
          )
            return
          // Native keyboard scrolling can finish *after* Home or a new
          // permission has reset this view. Move it synchronously instead.
          if (key === 'Home' || key === 'End') {
            view.scrollTop = key === 'Home' ? 0 : view.scrollHeight
          } else if (key === 'PageUp' || key === 'PageDown' || key === ' ') {
            const page = Math.floor(view.clientHeight * 0.875)
            view.scrollTop += key === 'PageUp' || event.shiftKey ? -page : page
          } else if (key === 'ArrowUp' || key === 'ArrowDown') {
            view.scrollTop += key === 'ArrowUp' ? -40 : 40
          } else return
          event.preventDefault()
        }}
      >
        {text}
      </pre>
    </div>
  )
}

export function PermissionActions({ issue, resolve }: { issue: Issue; resolve: (answer: string) => void }) {
  const { busy, foreground } = usePanel()
  const disabled = busy || foreground === false
  const turn = turnGrant(issue)
  return (
    <div className="rd-stack rd-tight">
      {turn && <p className="rd-muted">The requested permissions apply for the rest of this turn.</p>}
      <div
        className="rd-inline"
        onKeyDown={(e) => {
          // A held key may follow focus from a different request.
          if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
        }}
      >
        <button
          type="button"
          className="rd-btn rd-fill"
          disabled={disabled}
          onClick={() => resolve('Decline')}
        >
          Decline
        </button>
        <button
          type="button"
          className="rd-primary rd-fill"
          disabled={disabled}
          onClick={() => resolve('Allow once')}
        >
          {turn ? 'Allow for turn' : 'Allow once'}
        </button>
      </div>
    </div>
  )
}
