import { useId, useState } from 'react'
import type { RoleDraft } from './RolePicker'

export type Profile = RoleDraft & { skin: number; lead: boolean; receiveDelegation: boolean }

const labels = {
  name: 'Agent name',
  role: 'Role or purpose',
  skin: 'Appearance',
  model: 'Model and reasoning effort',
  instructions: 'Custom instructions',
  lead: 'Team lead',
  receiveDelegation: 'Receive assignments from lead',
}
type Field = keyof typeof labels
const fields = Object.keys(labels) as Field[]

// Model and effort must travel together. Taking just the newer model
// could apply the draft's effort to one that does not support it.
function same(field: Field, a: Profile, b: Profile) {
  return a[field] === b[field] && (field !== 'model' || a.effort === b.effort)
}

function describe(field: Field, profile: Profile) {
  if (field === 'model')
    return [profile.model || 'Project default', profile.effort || 'Default effort'].join(' · ')
  if (field === 'skin') return String(profile.skin + 1)
  const value = profile[field]
  if (typeof value === 'boolean') return value ? 'On' : 'Off'
  return String(value || 'Empty')
}

function Value({ id, label, text }: { id: string; label: string; text: string }) {
  const content = (
    <span className="rd-copy" dir="auto">
      {text}
    </span>
  )
  return text.length > 120 || text.includes('\n') ? (
    <details id={id}>
      <summary>{label} · Show full text</summary>
      {content}
    </details>
  ) : (
    <p id={id}>
      {label} · {content}
    </p>
  )
}

type Choice = { draft: Profile; takeSaved: boolean }

export function ProfileChanges({
  before,
  saved,
  draft,
  apply,
}: {
  before: Profile
  saved: Profile
  draft: Profile
  apply: (patch: Partial<Profile>) => void
}) {
  const group = useId()
  const [choices, setChoices] = useState<Partial<Record<Field, Choice>>>({})
  const changed = fields.filter((key) => !same(key, before, saved))
  const conflicts = changed.filter((key) => !same(key, before, draft) && !same(key, saved, draft))
  function selected(key: Field) {
    const choice = choices[key]
    return choice && same(key, choice.draft, draft) ? choice.takeSaved : undefined
  }
  const ready = conflicts.every((key) => selected(key) !== undefined)
  function merge() {
    if (!ready) return
    const patch: Partial<Profile> = {}
    for (const key of changed) {
      if (conflicts.includes(key) && !selected(key)) continue
      Object.assign(patch, { [key]: saved[key] })
      if (key === 'model') patch.effort = saved.effort
    }
    apply(patch)
  }
  return (
    <div className="rd-box rd-callout">
      <p role="alert">
        <strong>Agent profile changed.</strong>{' '}
        {conflicts.length
          ? 'Choose which edits to keep. Other saved changes will be applied to this draft.'
          : changed.length
            ? 'Review the saved changes below. Your other edits will stay in this draft.'
            : 'The saved values still match the profile you opened. Your edits are intact.'}
      </p>
      {changed.map((key) => {
        const conflict = conflicts.includes(key)
        const name = group + key
        return (
          <div className="rd-stack rd-tight" key={key}>
            <strong>{labels[key]}</strong>
            <Value id={name + '-saved'} label="Saved" text={describe(key, saved)} />
            {conflict && (
              <>
                <Value id={name + '-mine'} label="My draft" text={describe(key, draft)} />
                <div className="rd-inline rd-wrap" role="radiogroup" aria-label={labels[key] + ' conflict'}>
                  {[true, false].map((takeSaved) => (
                    <label key={String(takeSaved)} className="rd-check">
                      <input
                        type="radio"
                        name={name}
                        aria-describedby={name + (takeSaved ? '-saved' : '-mine')}
                        checked={selected(key) === takeSaved}
                        onChange={() => setChoices((prev) => ({ ...prev, [key]: { draft, takeSaved } }))}
                      />
                      {takeSaved ? 'Use saved' : 'Keep mine'}
                    </label>
                  ))}
                </div>
              </>
            )}
          </div>
        )
      })}
      <button type="button" className="rd-btn" disabled={!ready} onClick={merge}>
        {conflicts.length ? 'Apply choices' : changed.length ? 'Use saved changes' : 'Continue editing'}
      </button>
    </div>
  )
}
