import { useId, useLayoutEffect, useRef, useState } from 'react'
import { DatabaseZap, RotateCw } from 'lucide-react'
import type { Action, Project } from './types'
import './storage-alert.css'

type Props = { projects: Project[]; actionFor: (id: string) => Action }
type Hold = NonNullable<Project['storageHold']>

function SaveRow({ name, hold, act }: { name: string; hold: Hold; act: Action }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const errorId = useId()
  const row = useRef<HTMLLIElement>(null)
  const since = new Date(hold.since)
  useLayoutEffect(() => {
    if (error && row.current?.contains(document.activeElement))
      row.current.scrollIntoView({ block: 'nearest' })
  }, [error])
  async function retry() {
    if (saving) return
    setSaving(true)
    setError('')
    try {
      // Only a fresh project snapshot can clear the warning.
      await act('retryStorage', { id: hold.id })
    } catch (e) {
      setError(
        (e instanceof Error && e.message) || 'Could not save this project. Retry when storage is available.',
      )
    } finally {
      setSaving(false)
    }
  }
  return (
    <li ref={row}>
      <div>
        <strong title={name}>{name}</strong>
        <time dateTime={since.toISOString()} title={since.toLocaleString()}>
          Since {since.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </time>
      </div>
      <button
        type="button"
        className="btn"
        aria-label={'Retry save for ' + name}
        aria-disabled={saving}
        aria-busy={saving}
        aria-describedby={error ? errorId : undefined}
        onClick={retry}
      >
        <RotateCw size={14} />
        {saving ? 'Saving…' : 'Retry save'}
      </button>
      {error && (
        <p role="alert" id={errorId}>
          {error}
        </p>
      )}
    </li>
  )
}

export function StorageAlert({ projects, actionFor }: Props) {
  const affected = projects.filter((p): p is Project & { storageHold: Hold } => !p.demo && !!p.storageHold)
  if (!affected.length) return null
  return (
    <section className="storage-alert" aria-label="Unsaved turn activity">
      <div role="alert">
        <DatabaseZap size={19} />
        <div>
          <strong>
            Database save failed · {affected.length} {affected.length === 1 ? 'project' : 'projects'}
          </strong>
          <p>
            Some Codex updates are only in memory. New turns are on hold for the listed{' '}
            {affected.length === 1 ? 'project' : 'projects'}. Active turns may continue.{' '}
            <strong>Do not restart Relay until saved.</strong>
          </p>
        </div>
      </div>
      <ul>
        {affected.map((p) => {
          const hold = p.storageHold
          const duplicate = projects.some((other) => other.id !== p.id && other.name === p.name)
          const name = duplicate ? p.name + ' · ' + (p.cwd || p.id) : p.name
          // A delayed request from an older warning cannot change a replacement.
          return (
            <SaveRow key={JSON.stringify([p.id, hold.id])} name={name} hold={hold} act={actionFor(p.id)} />
          )
        })}
      </ul>
    </section>
  )
}
