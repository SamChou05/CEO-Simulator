import { useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import {
  CircleCheck,
  CircleDot,
  CircleX,
  Clock3,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  X,
} from 'lucide-react'
import { label, stateOf, type Item } from './model'

// Relay replaces act on each snapshot. Only explicit navigation and refresh
// should start another read. Ignore completions after leaving a view.
export function useRead<T>(load: () => Promise<T>) {
  const read = useEffectEvent(load)
  const [key, setKey] = useState(0)
  const [result, setResult] = useState<{ key: number; value?: T; error?: string; at: Date }>()
  useEffect(() => {
    let current = true
    queueMicrotask(async () => {
      if (!current) return
      try {
        const value = await read()
        if (current) setResult({ key, value, at: new Date() })
      } catch (error) {
        if (current)
          setResult({
            key,
            at: new Date(),
            error: (error instanceof Error && error.message) || 'Check Relay’s connection and try again.',
          })
      }
    })
    return () => {
      current = false
    }
  }, [key])
  return {
    ...(result?.key === key ? result : undefined),
    busy: result?.key !== key,
    reload: () => setKey((current) => current + 1),
  }
}

export function Heading({
  repo,
  close,
  reload,
  busy,
  children,
}: {
  repo: string
  close: () => void
  reload?: () => void
  busy?: boolean
  children?: ReactNode
}) {
  return (
    <div className="gh-top">
      <span className="gh-mark">
        <GitPullRequest size={19} />
      </span>
      <div>
        <h2>GitHub</h2>
        <span title={repo}>{repo}</span>
      </div>
      <span className="gh-readonly">Read-only</span>
      {children}
      {reload && (
        <button
          className="icon-btn"
          title="Refresh from GitHub"
          aria-label="Refresh from GitHub"
          disabled={busy}
          onClick={reload}
        >
          <RefreshCw size={16} />
        </button>
      )}
      <button className="icon-btn" title="Close GitHub" aria-label="Close GitHub" onClick={close}>
        <X size={18} />
      </button>
    </div>
  )
}

export function Notice({
  title,
  message,
  retry,
  loading,
}: {
  title: string
  message?: string
  retry?: () => void
  loading?: boolean
}) {
  const Icon = loading ? LoaderCircle : retry ? TriangleAlert : CircleDot
  return (
    <div className="gh-notice" role={retry ? 'alert' : 'status'}>
      <Icon size={23} className={loading ? 'gh-spin' : ''} />
      <h3>{title}</h3>
      {message && <p>{message}</p>}
      {retry && (
        <button className="btn" onClick={retry}>
          <RefreshCw size={14} />
          Try again
        </button>
      )}
    </div>
  )
}

export function ItemIcon({ item }: { item: Item }) {
  const state = stateOf(item)
  const Icon =
    item.kind === 'issue'
      ? state === 'OPEN'
        ? CircleDot
        : CircleCheck
      : state === 'MERGED'
        ? GitMerge
        : state === 'CLOSED'
          ? GitPullRequestClosed
          : state === 'DRAFT'
            ? GitPullRequestDraft
            : GitPullRequest
  return (
    <Icon
      size={17}
      className={'gh-' + state.toLowerCase()}
      aria-label={label(state) + (item.kind === 'issue' ? ' issue' : ' pull request')}
    />
  )
}

export function Signal({ state, fallback }: { state?: string; fallback?: string }) {
  const bad = [
    'FAILURE',
    'ERROR',
    'CANCELLED',
    'TIMED_OUT',
    'ACTION_REQUIRED',
    'CHANGES_REQUESTED',
    'DIRTY',
    'STARTUP_FAILURE',
  ].includes(state || '')
  const good = state === 'SUCCESS' || state === 'APPROVED'
  const waiting = [
    'PENDING',
    'EXPECTED',
    'IN_PROGRESS',
    'QUEUED',
    'WAITING',
    'REVIEW_REQUIRED',
    'BEHIND',
  ].includes(state || '')
  const Icon = bad ? CircleX : good ? CircleCheck : waiting ? Clock3 : undefined
  return (
    <span className={'gh-signal ' + (bad ? 'gh-bad' : good ? 'gh-good' : waiting ? 'gh-waiting' : '')}>
      {Icon && <Icon size={14} />}
      {state ? label(state) : fallback}
    </span>
  )
}
