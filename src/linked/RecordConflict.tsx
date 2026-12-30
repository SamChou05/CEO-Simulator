import { useId, useState } from 'react'
import TextComparison from '../TextComparison'
import { fieldKeys } from './edits'
import type { Fields } from './model'

type Key = keyof Fields
type Props = {
  initial?: Fields
  latest: Fields
  values: Fields
  labels: Fields
  disabled: boolean
  clean: boolean
  update: (merged: Fields) => void
}

// Mounted for one saved revision. Never reuse a decision if either side
// of the comparison has changed while the user was reading it.
export default function RecordConflict({ initial, latest, values, labels, disabled, clean, update }: Props) {
  const group = useId()
  const [choices, choose] = useState<Partial<Record<Key, { draft: string; saved: boolean }>>>({})
  const merged = { ...values }
  const conflicts: Key[] = []
  const incoming: Key[] = []
  const kept: Key[] = []
  let ready = true
  for (const key of fieldKeys) {
    if (latest[key] === values[key]) continue
    if (initial && initial[key] === values[key]) {
      incoming.push(key)
      merged[key] = latest[key]
    } else if (initial && initial[key] === latest[key]) kept.push(key)
    else {
      conflicts.push(key)
      const choice = choices[key]
      if (!choice || choice.draft !== values[key]) ready = false
      else if (choice.saved) merged[key] = latest[key]
    }
  }
  return (
    <section className="lk-conflict" aria-label="Review newer changes">
      <strong role="status">This record has a newer version.</strong>
      {kept.length > 0 && <span>Keeping your edits to {kept.map((k) => labels[k]).join(', ')}.</span>}
      {incoming.map((key) => (
        <div key={key}>
          <b>{labels[key]} · Latest saved</b>
          <div className="lk-version" dir="auto" tabIndex={0}>
            {latest[key] || <em>Empty</em>}
          </div>
        </div>
      ))}
      {conflicts.length > 0 && <span>Choose which version to keep for each field.</span>}
      {conflicts.map((key) => (
        <fieldset key={key} disabled={disabled}>
          <legend>{labels[key]}</legend>
          {[false, true].map((saved) => {
            const title = saved ? 'Latest saved' : 'My draft'
            const id = group + key + (saved ? '-saved' : '-draft')
            const selected = choices[key]
            return (
              <div key={title}>
                <label>
                  <input
                    type="radio"
                    name={group + key}
                    aria-describedby={key === 'body' ? undefined : id}
                    checked={selected?.draft === values[key] && selected.saved === saved}
                    onChange={() => choose({ ...choices, [key]: { draft: values[key], saved } })}
                  />
                  {title}
                </label>
                {key !== 'body' && (
                  <div id={id} dir="auto" tabIndex={0} className="lk-version">
                    {(saved ? latest[key] : values[key]) || <em>Empty</em>}
                  </div>
                )}
              </div>
            )
          })}
          {key === 'body' && (
            <TextComparison
              before={values[key]}
              after={latest[key]}
              left="My draft"
              right="Latest saved"
              showLabels={false}
            />
          )}
        </fieldset>
      ))}
      <div className="lk-row">
        <button className="btn" disabled={!ready || disabled} onClick={() => update(merged)}>
          {clean ? 'Show latest version' : 'Update draft'}
        </button>
        {!clean && <small>Review before saving the record.</small>}
      </div>
    </section>
  )
}
