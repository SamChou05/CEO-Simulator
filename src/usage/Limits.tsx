import { useId, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { Action, Project } from '../types'
import type { ProgressRow, UsageSnapshot } from './Usage'
import { LimitsImpact } from './LimitsImpact'
import './Limits.css'

export type Limits = { concurrent: number; turns: number; peer: number }

const fields = [
  ['concurrent', 'Concurrent turns', 'Queued work waits when all project slots are full.'],
  [
    'turns',
    'Turns per root task',
    'Includes delegates, retries and resumes. Standalone messages get their own budget.',
  ],
  ['peer', 'Peer turns per root task', 'Applies only to automatic turns triggered by agents’ messages.'],
] as const

type Props = {
  p: Project
  rows: ProgressRow[]
  usage: UsageSnapshot
  act: Action
}
type Policy = { revision: number; limits: Limits }
type Edits = Partial<Record<keyof Limits, string>>
type Draft = Policy & { edits: Edits }
const describe = (limit: number) => (limit ? limit.toLocaleString() : 'unlimited')
const different = (a: Limits, b: Limits) => fields.some(([key]) => a[key] !== b[key])

export function LimitForm({ p, usage, rows, act }: Props) {
  const { limits, limitRevision: revision } = usage
  const [draft, edit] = useState<Draft>()
  const [saved, acknowledge] = useState<Policy>()
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState('')
  const submitting = useRef(false)
  const first = useRef<HTMLInputElement>(null)
  const fieldId = useId()
  const ready = revision != null && Number.isSafeInteger(revision) && revision >= 0
  const syncing = saved && ready && saved.revision > revision
  const current = syncing ? saved.limits : limits
  const stale = draft && (draft.revision !== revision || different(draft.limits, current))
  const next = { ...current }
  const edits = draft?.edits ?? {}
  const invalid = (key: keyof Limits) => {
    const raw = edits[key]
    return raw !== undefined && (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))
  }
  for (const [key] of fields) if (edits[key] !== undefined) next[key] = Number(edits[key])
  const valid = fields.every(([key]) => !invalid(key))
  const changed = !valid || different(next, current)
  const canSave = ready && !syncing && !!draft && !stale && !saving && valid && changed

  function begin(changes: Edits) {
    if (!ready) return
    // Drop edits already satisfied by another tab. A later change to one
    // of those fields should follow the live value like an untouched input.
    const pending = { ...changes }
    for (const [key] of fields) if (pending[key] === String(current[key])) delete pending[key]
    edit({ revision, limits: { ...current }, edits: pending })
    acknowledge(undefined)
    fail('')
  }
  function change(key: keyof Limits, value: string) {
    const updated = { ...edits, [key]: value }
    if (value === String(current[key])) delete updated[key]
    if (!Object.keys(updated).length) edit(undefined)
    else if (draft) edit({ ...draft, edits: updated })
    else begin(updated)
    fail('')
  }

  async function save() {
    if (!canSave || !draft || submitting.current) return
    submitting.current = true
    setSaving(true)
    fail('')
    try {
      const changes: Partial<Limits> = {}
      for (const [key] of fields) if (next[key] !== current[key]) changes[key] = next[key]
      const result = await act('usageLimits', { ...changes, expectedRevision: draft.revision })
      if (result !== draft.revision + 1)
        throw new Error('Save unconfirmed. Check the latest limits before trying again.')
      acknowledge({ revision: result, limits: next })
      edit(undefined)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save limits.')
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }
  return (
    <form
      className="usage-limits"
      aria-label="Project limits"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <h3 className="inline">
        <SlidersHorizontal size={16} aria-hidden />
        Project limits
      </h3>
      <p>
        Enter 0 to remove a project limit. Counts stay intact and submitted turns can finish.
        {usage.ceilings && ' Assignment ceilings stay in place.'}
      </p>
      {fields.map(([key, label, help]) => (
        <div className="usage-field" key={key}>
          <label>
            {label}
            <input
              ref={key === 'concurrent' ? first : undefined}
              type="number"
              name={key}
              min={0}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              required
              readOnly={!ready || saving || !!syncing}
              value={edits[key] ?? current[key]}
              aria-invalid={invalid(key)}
              aria-describedby={fieldId + key}
              onChange={(event) => change(key, event.target.value)}
            />
          </label>
          <div id={fieldId + key}>
            {draft && (edits[key] !== undefined || draft.limits[key] !== current[key]) && (
              <p className="limit-values">
                {draft.limits[key] !== current[key] && 'Started at ' + describe(draft.limits[key]) + ' · '}
                Current {describe(current[key])}
                {next[key] !== current[key] && !invalid(key) && ' → ' + describe(next[key])}
              </p>
            )}
            {invalid(key) ? (
              <p role="alert">Enter a whole number from 0 to {Number.MAX_SAFE_INTEGER.toLocaleString()}.</p>
            ) : (
              <p>{help}</p>
            )}
          </div>
        </div>
      ))}
      {!ready && <p role="alert">Limit review unavailable. Refresh to load the latest settings.</p>}
      {ready && stale && !saving && (
        <div className="limit-conflict">
          <p role="alert">
            {error ||
              (different(draft.limits, current)
                ? 'Limits changed while you were editing.'
                : 'A budget decision changed. The limits are now the same.')}{' '}
            {changed ? 'Your edits are still here.' : 'Your edits match the current limits.'}
          </p>
          {changed && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                begin(edits)
                first.current?.focus()
              }}
            >
              Review against current
            </button>
          )}
        </div>
      )}
      {draft && !stale && changed && valid && <LimitsImpact p={p} usage={usage} current={rows} next={next} />}
      <div className="inline limit-actions">
        <button className="btn primary" disabled={!canSave}>
          {saving ? 'Saving…' : 'Save limits'}
        </button>
        {draft && (
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => {
              edit(undefined)
              fail('')
              first.current?.focus()
            }}
          >
            {stale && !changed ? 'Use current limits' : 'Discard'}
          </button>
        )}
      </div>
      {saved && ready && (
        <p role="status">
          {syncing
            ? 'Limits saved · Waiting for current usage…'
            : saved.revision === revision && !different(saved.limits, current)
              ? 'Limits saved'
              : 'Budget changed since your save.'}
        </p>
      )}
      {error && !stale && <p role="alert">{error}</p>}
    </form>
  )
}
