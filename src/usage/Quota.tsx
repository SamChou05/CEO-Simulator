import { useState } from 'react'
import { useWakeAt } from '../attention/useAttention'
import type { Action, Snapshot } from '../types'
import './Quota.css'

type QuotaWindow = {
  kind: 'primary' | 'secondary'
  usedPercent: number
  minutes: number | null
  resetsAt: number | null
}
type Bucket = { label: string; windows: QuotaWindow[] }

const messages = {
  idle: 'Checked on request.',
  loading: 'Checking account quota…',
  demo: 'Quota is unavailable in the demo.',
  offline: 'Codex is offline. Reconnect to check quota.',
  signedOut: 'Sign in to Codex to check quota.',
  unavailable: 'Quota unknown. No report available.',
  failed: 'Quota unknown. Check failed.',
}

type Reading = { status: 'ok'; checkedAt: number; buckets: Bucket[] }
export type Report = Reading | { status: keyof typeof messages }
type Props = { act: Action; snapshot?: Pick<Snapshot, 'online' | 'signedIn'> }

// A display reminder only. Codex reports reset times, not a guarantee of freshness.
const remindAfter = 5 * 60_000

function LocalTime({ at }: { at: number }) {
  const date = new Date(at)
  return (
    <time dateTime={date.toISOString()}>
      {date.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      })}
    </time>
  )
}

function duration({ minutes }: QuotaWindow) {
  if (!minutes) return 'Length unknown'
  const label = (n: number, unit: string) => n + ' ' + unit + (n === 1 ? '' : 's')
  if (minutes % 1440 === 0) return label(minutes / 1440, 'day')
  if (minutes % 60 === 0) return label(minutes / 60, 'hour')
  return label(minutes, 'minute')
}

function Windows({
  bucket,
  showLabel,
  now,
  historical,
}: {
  bucket: Bucket
  showLabel: boolean
  now: number
  historical: boolean
}) {
  return (
    <div className="usage-quota-bucket">
      {showLabel && <strong>{bucket.label}</strong>}
      <div className="usage-quota-windows">
        {bucket.windows.map((window) => {
          const label = (window.kind === 'primary' ? 'Primary' : 'Secondary') + ' · ' + duration(window)
          const elapsed = window.resetsAt != null && window.resetsAt <= now
          const previous = elapsed || historical
          return (
            <div key={window.kind} className={previous ? 'usage-quota-previous' : undefined}>
              <div className="usage-quota-label">
                <span>{label}</span>
                <strong>
                  {previous && 'Was '}
                  {window.usedPercent}% used
                </strong>
              </div>
              {!previous && (
                <div
                  className="usage-quota-track"
                  role="meter"
                  aria-label={bucket.label + ' · ' + label + ' used'}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={window.usedPercent}
                >
                  <span style={{ width: window.usedPercent + '%' }} />
                </div>
              )}
              <p>
                {window.resetsAt == null ? (
                  'Reset time unknown'
                ) : (
                  <>
                    {elapsed ? 'Reset was due' : 'Reported reset'} <LocalTime at={window.resetsAt} />
                  </>
                )}
              </p>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export default function Quota({ act, snapshot }: Props) {
  // Usage remounts this component on project, connection or sign-in changes.
  // Keep a previous reading only for retries within the same mounted session.
  const blocked =
    snapshot?.online === false ? 'offline' : snapshot?.signedIn === false ? 'signedOut' : undefined
  const [request, setRequest] = useState<Report['status']>('idle')
  const [last, setLast] = useState<Reading>()
  const status = blocked ?? request
  const report = blocked ? undefined : last
  const now = Math.max(Date.now(), report?.checkedAt ?? 0)
  const reminder = report ? report.checkedAt + remindAfter : Infinity
  const resets = report?.buckets.flatMap((b) => b.windows.map((w) => w.resetsAt ?? Infinity)) ?? []
  const old = now >= reminder
  const elapsed = resets.some((at) => at <= now)
  // Wake only to change local labels. Account reads always require a click.
  useWakeAt(Math.min(...[reminder, ...resets].filter((at) => at > now)))

  function notice() {
    if (report && (status === 'unavailable' || status === 'failed'))
      return 'No new report. Showing previous values.'
    if (status !== 'ok') return messages[status]
    if (old) return 'This report is at least 5 minutes old. Refresh to check usage.'
    if (elapsed) return 'A reset time has passed. Refresh to check usage.'
  }

  async function check() {
    setRequest('loading')
    try {
      const response: Report = await act('readQuota')
      if (response.status === 'ok') {
        if (!response.buckets.length) return setRequest('unavailable')
        setLast(response)
      } else if (response.status !== 'unavailable' && response.status !== 'failed') {
        setLast(undefined)
      }
      setRequest(response.status)
    } catch {
      setRequest('failed')
    }
  }

  const message = notice()
  const main = report?.buckets.find((bucket) => bucket.label === 'Codex')
  return (
    <section className="usage-quota" aria-label="Codex account quota">
      <div className="usage-quota-head">
        <div>
          <h3>Codex account quota</h3>
          <p>Shared across projects. {status === 'idle' && messages.idle}</p>
        </div>
        <button type="button" className="btn" disabled={!!blocked || status === 'loading'} onClick={check}>
          {report
            ? 'Refresh quota'
            : blocked || status === 'idle' || status === 'loading'
              ? 'Check quota'
              : 'Retry'}
        </button>
      </div>
      <div role="status">
        {report && (
          <p>
            Checked <LocalTime at={report.checkedAt} />
            {!main
              ? ' · Main quota unknown'
              : main.windows.length === 1
                ? ' · Only ' + main.windows[0].kind + ' window reported'
                : ''}
          </p>
        )}
        {message && status !== 'idle' && (
          <p className={report && status !== 'loading' ? 'usage-quota-notice' : undefined}>{message}</p>
        )}
      </div>
      {report?.buckets.map((bucket) => (
        <Windows
          key={bucket.label}
          bucket={bucket}
          showLabel={report.buckets.length > 1 || bucket.label !== 'Codex'}
          now={now}
          historical={old || status !== 'ok'}
        />
      ))}
    </section>
  )
}
