import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, Tag } from 'lucide-react'
import { colors, type Hue } from '../preferences'
import { accentStyle, labelLimit, useMapAccents, type MapAccent } from './mapAccents'

export function MapLabelEditor({ id }: { id: string }) {
  const trigger = useRef<HTMLButtonElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const { get, editable, change, temporary } = useMapAccents()
  const [draft, setDraft] = useState<MapAccent>()
  const open = !!draft
  useLayoutEffect(() => {
    // On a short bottom inspector, show the actions with the input.
    if (open) form.current?.scrollIntoView({ block: 'nearest' })
    else if (trigger.current === document.activeElement)
      trigger.current?.parentElement?.scrollIntoView({ block: 'nearest' })
  }, [open])
  const group = useId()
  if (!editable(id)) return null
  const saved = get(id)
  const title = saved ? 'Edit map label' : 'Add map label'
  function close() {
    setDraft(undefined)
    trigger.current?.focus()
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mi-label-trigger"
        style={saved && accentStyle(saved.color)}
        aria-label={title}
        aria-description={saved && [saved.label, saved.color].filter(Boolean).join(' · ')}
        aria-expanded={open}
        title={title}
        onClick={() => (draft ? close() : setDraft(saved ?? { color: 'Violet' }))}
      >
        <Tag size={13} aria-hidden />
        <bdi>{saved?.label || saved?.color || 'Label'}</bdi>
      </button>
      {draft && (
        <form
          ref={form}
          className="mi-label-form"
          aria-label="Map label"
          onSubmit={(event) => {
            event.preventDefault()
            change(id, { color: draft.color, label: draft.label?.trim() || undefined })
            close()
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            close()
          }}
        >
          <label>
            Map label <span>(optional)</span>
            <input
              autoFocus
              aria-label="Map label"
              autoComplete="off"
              dir="auto"
              maxLength={labelLimit}
              placeholder="API team"
              value={draft.label ?? ''}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
            />
          </label>
          <div className="mi-label-colors" role="radiogroup" aria-label="Label color">
            {(Object.keys(colors) as Hue[]).map((color) => (
              <label key={color} title={color} style={accentStyle(color)}>
                <input
                  type="radio"
                  name={group}
                  checked={draft.color === color}
                  aria-label={color}
                  onChange={() => setDraft({ ...draft, color })}
                />
                {draft.color === color && <Check size={13} aria-hidden />}
              </label>
            ))}
            <span>{draft.color}</span>
          </div>
          <p>This browser · All missions in this project</p>
          <div className="mi-label-actions">
            {saved && (
              <button
                type="button"
                aria-label="Remove label"
                onClick={() => {
                  change(id)
                  close()
                }}
              >
                Remove
              </button>
            )}
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" aria-label="Save label">
              Save
            </button>
          </div>
        </form>
      )}
      {temporary && <span role="status">Map labels are temporary in this tab.</span>}
    </>
  )
}
