import { useLayoutEffect, useState } from 'react'
import type { Worker } from '../types'
import { colors } from '../workspaceColors'
import { detailLabels, headings } from './mapAppearanceStore'
import { cardAvatars, cardStyles, type CardSettings, type useCardSettings } from './mapCardSettings'

const labels = {
  heading: 'Heading',
  ...detailLabels,
  avatar: 'Avatar style',
  emphasis: 'Emphasis',
  color: 'Card color',
}
const fields = Object.keys(labels) as (keyof CardSettings)[]
const named = (values: object) => Object.fromEntries(Object.keys(values).map((name) => [name, name]))
const choices: Partial<Record<keyof CardSettings, Record<string, string>>> = {
  heading: headings,
  avatar: named(cardAvatars),
  emphasis: cardStyles,
  color: named(colors),
}
const visibility: Record<string, string> = { true: 'Show', false: 'Hide' }

function describe(key: keyof CardSettings, value?: CardSettings[keyof CardSettings]) {
  if (value !== undefined) return (choices[key] ?? visibility)[String(value)]
  if (key === 'avatar') return 'Agent avatar'
  if (key === 'color') return 'Workspace accent'
  if (key === 'emphasis') return 'Auto'
  return 'Use map default'
}

export function BatchCardStyles({
  options,
  initial,
  settings,
  close,
}: {
  options: Worker[]
  initial: string
  settings: ReturnType<typeof useCardSettings>
  close: () => void
}) {
  const [ids, setIds] = useState([initial])
  const [patch, setPatch] = useState<CardSettings>({})
  const selected = options.filter((w) => ids.includes(w.id))
  const all = selected.length === options.length
  const valid = selected.length === ids.length
  const changed = fields.filter((key) => Object.hasOwn(patch, key))
  useLayoutEffect(() => {
    if (!valid) close()
  }, [valid, close])
  function edit(key: keyof CardSettings, choice: string) {
    if (choice === 'keep') {
      const next = { ...patch }
      delete next[key]
      return setPatch(next)
    }
    const value = choice === 'map' ? undefined : choices[key] ? choice : choice === 'true'
    setPatch({ ...patch, [key]: value })
  }
  const ready = valid && selected.length > 0 && changed.length > 0
  return (
    <>
      <div className="map-look-scroll batch-card-scroll">
        <fieldset>
          <legend>
            Agent cards · {selected.length} of {options.length}
          </legend>
          <button
            type="button"
            className="batch-select"
            onClick={() => setIds(all ? [] : options.map((w) => w.id))}
          >
            {all ? 'Clear selection' : 'Select all'}
          </button>
          <div className="batch-roster">
            {options.map((w) => (
              <label key={w.id}>
                {w.name}
                <input
                  type="checkbox"
                  checked={ids.includes(w.id)}
                  autoFocus={w.id === initial}
                  onChange={(e) =>
                    setIds(e.target.checked ? [...ids, w.id] : ids.filter((id) => id !== w.id))
                  }
                />
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Style changes</legend>
          {fields.map((key) => {
            const mixed = new Set(selected.map((w) => settings.get(w.id)?.[key])).size > 1
            const choice = Object.hasOwn(patch, key) ? String(patch[key] ?? 'map') : 'keep'
            return (
              <label key={key}>
                {labels[key]}
                <select value={choice} onChange={(e) => edit(key, e.target.value)}>
                  <option value="keep">{mixed ? 'Keep mixed values' : 'Leave unchanged'}</option>
                  <option value="map">{describe(key)}</option>
                  {Object.entries(choices[key] ?? visibility).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )
          })}
          <p>
            Auto adds a stripe only when a card color is set. Avatar style keeps each card’s visibility
            setting.
          </p>
        </fieldset>
        <div role="status">
          {ready && (
            <p>
              {selected.length > 4
                ? `Apply to ${selected.length} cards.`
                : `Apply to ${selected.map((w) => w.name).join(', ')}.`}
              <br />
              {changed.map((key) => labels[key] + ' · ' + describe(key, patch[key])).join(', ')}.
            </p>
          )}
        </div>
        {settings.temporary && <p role="alert">Card settings last only in this tab.</p>}
      </div>
      <div className="map-look-actions">
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!ready}
          onClick={() => {
            if (ready) {
              settings.changeMany(ids, patch)
              close()
            }
          }}
        >
          Apply changes
        </button>
      </div>
    </>
  )
}
