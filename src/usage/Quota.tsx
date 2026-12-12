import { useState } from 'react'
import type { Action } from '../types'
import './Quota.css'

type QuotaWindow = {
  kind: 'primary' | 'secondary'
  usedPercent: number
  minutes: number | null
  resetsAt: number | null
}
type Bucket = { label: string; windows: QuotaWindow[] }

const messages = {
  idle: 'Shared across projects. Checked on request.',
  loading: 'Checking account quota…',
  demo: 'Quota is unavailable in the demo.',
  offline: 'Codex is offline. Reconnect to check quota.',
  signedOut: 'Sign in to Codex to check quota.',
  unavailable: 'Codex did not report quota for this account.',
  failed: 'Could not check quota. Check your connection and try again.',
}

type Report = { status: 'ok'; checkedAt: number; buckets: Bucket[] } | { status: keyof typeof messages }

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

function duration({ minutes, kind }: QuotaWindow) {
  if (!minutes) return kind === 'primary' ? 'Primary' : 'Secondary'
  const label = (n: number, unit: string) => n + ' ' + unit + (n === 1 ? '' : 's')
  if (minutes % 1440 === 0) return label(minutes / 1440, 'day')
  if (minutes % 60 === 0) return label(minutes / 60, 'hour')
  return label(minutes, 'minute')
}

function Windows({ bucket, showLabel }: { bucket: Bucket; showLabel: boolean }) {
  return (
    <div className="usage-quota-bucket">
      {showLabel && <strong>{bucket.label}</strong>}
      <div className="usage-quota-windows">
        {bucket.windows.map((window) => {
          const label = duration(window)
          return (
            <div key={window.kind}>
              <div className="usage-quota-label">
                <span>{label}</span>
                <strong>{window.usedPercent}% used</strong>
              </div>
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
              <p>
                {window.resetsAt == null ? (
                  'Reset time unavailable'
                ) : (
                  <>
                    Resets <LocalTime at={window.resetsAt} />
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

export default function Quota({ act }: { act: Action }) {
  const [report, setReport] = useState<Report>({ status: 'idle' })
  const { status } = report

  async function check() {
    setReport({ status: 'loading' })
    try {
      const response: Report = await act('readQuota')
      setReport(response.status === 'ok' && !response.buckets.length ? { status: 'unavailable' } : response)
    } catch {
      setReport({ status: 'failed' })
    }
  }

  return (
    <section className="usage-quota" aria-label="Codex account quota">
      <div className="usage-quota-head">
        <div>
          <h3>Codex account quota</h3>
          <p role="status">
            {status === 'ok' ? (
              <>
                Checked <LocalTime at={report.checkedAt} />
              </>
            ) : (
              messages[status]
            )}
          </p>
        </div>
        <button type="button" className="btn" disabled={status === 'loading'} onClick={check}>
          {status === 'ok'
            ? 'Refresh quota'
            : status === 'idle' || status === 'loading'
              ? 'Check quota'
              : 'Retry'}
        </button>
      </div>
      {status === 'ok' &&
        report.buckets.map((bucket) => (
          <Windows
            key={bucket.label}
            bucket={bucket}
            showLabel={report.buckets.length > 1 || bucket.label !== 'Codex'}
          />
        ))}
    </section>
  )
}
