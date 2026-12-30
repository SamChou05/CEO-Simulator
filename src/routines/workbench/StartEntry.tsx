import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { deskRequest } from '../../desks/data'
import { sameInputs, type Editor, type Entry, type Version } from './model'
import { reuseEntry, reuseOptions } from './reuse'

type Props = {
  heading: string
  space?: string
  entry: Entry
  from: Version
  current: Version
  unfinished: boolean
  cancel: () => void
  start: (next: Editor) => boolean
}

export default function StartEntry({
  heading,
  space,
  entry,
  from,
  current,
  unfinished,
  cancel,
  start,
}: Props) {
  const [selected, select] = useState(new Map<string, string>())
  const [error, fail] = useState('')
  const [checking, check] = useState(false)
  const job = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => job.current?.abort(), [])
  const choices = reuseOptions(entry, from, current)
  const next = reuseEntry(entry, from, current, selected)
  const missing = [...selected.values()].includes('')
  const conflict = !missing && new Set(selected.values()).size < selected.size

  function choose(id: string, target?: string) {
    const fields = new Map(selected)
    if (target === undefined) fields.delete(id)
    else fields.set(id, target)
    select(fields)
    fail('')
  }

  async function begin() {
    if (!next || job.current) return
    const request = new AbortController()
    job.current = request
    check(true)
    fail('')
    try {
      if (space) {
        // Verify the two immutable records in case another window changed the setup or removed the entry.
        const { result } = await deskRequest('/routines', { action: 'inspect', space }, request.signal)
        if (request.signal.aborted) return
        const saved = result.entries.find((row: Entry) => row.id === entry.id)
        if (
          result.versions[0].revision !== current.revision ||
          !saved ||
          (saved.revision ?? 1) !== from.revision ||
          !sameInputs(saved.inputs, entry.inputs)
        ) {
          fail('The workspace or saved entry changed. Reload Relay and choose the entry again.')
          return
        }
      }
      if (!start(next))
        fail('Relay couldn’t save the draft on this device. Your current entry is still open.')
    } catch {
      if (!request.signal.aborted) fail('Couldn’t check the saved entry. Try again when Relay is available.')
    } finally {
      job.current = null
      if (!request.signal.aborted) check(false)
    }
  }

  return (
    <>
      <h2 id={heading}>Start next entry</h2>
      <p>
        Choose what to reuse from <strong>{entry.title}</strong>. The title and output start blank.
      </p>
      <div className="routine-choices">
        {choices.map(({ id, label, value, match }, index) => (
          <div key={id} className="routine-choice">
            <label>
              <input
                type="checkbox"
                aria-label={'Reuse ' + label}
                aria-describedby={heading + '-value-' + index}
                checked={selected.has(id)}
                disabled={checking}
                onChange={(e) => choose(id, e.target.checked ? (match ?? '') : undefined)}
              />
              <span>{label}</span>
            </label>
            <div id={heading + '-value-' + index} className="routine-value">
              {value}
            </div>
            {selected.has(id) && (
              <label className="routine-destination">
                <ArrowRight aria-hidden="true" size={15} />
                <select
                  aria-label={'Destination for ' + label}
                  value={selected.get(id)}
                  disabled={checking}
                  onChange={(e) => choose(id, e.target.value)}
                >
                  <option value="" disabled>
                    Choose a field…
                  </option>
                  {current.fieldIds.map((field, i) => (
                    <option key={field} value={field}>
                      {current.routine.fields[i]}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
        ))}
      </div>
      {unfinished && <p>Your current draft will stay in Draft recovery.</p>}
      {missing && <p role="status">Choose where each selected detail should go.</p>}
      {conflict && <p role="alert">Choose a different destination for each input.</p>}
      {error && <p role="alert">{error}</p>}
      <div className="routine-actions">
        <button type="button" className="btn" onClick={cancel}>
          Cancel
        </button>
        <button type="button" className="btn primary" disabled={!next || checking} onClick={begin}>
          {checking ? 'Checking…' : 'Start draft'}
        </button>
      </div>
    </>
  )
}
