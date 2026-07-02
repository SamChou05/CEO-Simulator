import { useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { Action } from '../types'

export type Limits = { concurrent: number; turns: number; peer: number }

const fields = [
  ['concurrent', 'Concurrent turns', 'When all slots are full, queued work waits for a turn to finish.'],
  [
    'turns',
    'Turns per root task',
    'One budget covers the task, delegated work, retries, resumes and message turns.',
  ],
  [
    'peer',
    'Peer turns per root task',
    'Pause automatic turns triggered by agents’ messages once they reach this limit.',
  ],
] as const

export function LimitForm({ limits, act }: { limits: Limits; act: Action }) {
  const [edits, setEdits] = useState<Partial<Record<keyof Limits, string>>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const values = { ...limits }
  for (const [field] of fields) values[field] = Number(edits[field] ?? limits[field])
  const changed = fields.some(([field]) => values[field] !== limits[field])

  async function save() {
    if (saving || !changed) return
    setSaving(true)
    setError('')
    try {
      await act('usageLimits', values)
      setEdits({})
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save limits.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      className="usage-limits"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <h3 className="inline">
        <SlidersHorizontal size={16} />
        Project limits
      </h3>
      <p>Enter 0 for no limit. Changing limits preserves existing counts and lets running turns finish.</p>
      {fields.map(([field, label, help]) => (
        <div className="usage-field" key={field}>
          <label>
            {label}
            <input
              type="number"
              name={field}
              min={0}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              required
              disabled={saving}
              value={edits[field] ?? limits[field]}
              onChange={(event) => {
                setEdits({ ...edits, [field]: event.target.value })
                setError('')
                setSaved(false)
              }}
            />
          </label>
          <p>{help}</p>
        </div>
      ))}
      <p>A standalone message gets its own budget when it starts a turn.</p>
      <div className="inline">
        <button className="btn primary" disabled={!changed || saving}>
          {saving ? 'Saving…' : 'Save limits'}
        </button>
        {changed && (
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => {
              setEdits({})
              setError('')
            }}
          >
            Discard
          </button>
        )}
        {saved && <span role="status">Limits saved</span>}
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}
