import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Pencil, Trash2, X } from 'lucide-react'
import { useSavedGroups, limit, fold, validMembers } from './mapGroupStore'
import type { Project, Worker } from '../types'
import './map-saved-groups.css'

type Editor = { ids: string[]; previous?: string; remove?: boolean }

// Include archived rows when checking uniqueness. A namesake can never
// replace an absent agent, even when only one of two IDs is on this map.
function resolver(p: Project, available: string[]) {
  const visible = new Set(available)
  const roster = new Map<string, Worker | null>()
  for (const w of p.workers) roster.set(w.id, roster.has(w.id) ? null : w)
  return (ids: string[]) => {
    const names: string[] = []
    const present: string[] = []
    let archived = 0,
      missing = 0,
      ambiguous = 0,
      outside = 0
    if (!validMembers(ids)) return { names, present, warning: 'Missing or duplicate saved IDs' }
    for (const id of ids) {
      const w = roster.get(id)
      if (w === null) ambiguous++
      else if (!w) missing++
      else if (w.archived) archived++
      else if (!visible.has(id)) outside++
      else {
        present.push(id)
        names.push(w.name)
      }
    }
    const warning = [
      outside && outside + ' outside this mission',
      archived && archived + ' archived',
      missing && missing + ' missing',
      ambiguous && ambiguous + (ambiguous === 1 ? ' duplicate ID' : ' duplicate IDs'),
    ]
      .filter(Boolean)
      .join(' · ')
    return { names, present, warning }
  }
}

type Props = {
  p: Project
  saved: ReturnType<typeof useSavedGroups>
  available: string[]
  create?: string[]
  back: () => void
  close: () => void
  show: (ids: string[]) => void
}

export function MapSavedGroups({ p, saved, available, create, back, close, show }: Props) {
  const { groups, write, temporary } = saved
  const [editor, edit] = useState<Editor | undefined>(() => (create ? { ids: create } : undefined))
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const resolve = resolver(p, available)
  const adding = editor && !editor.previous
  const removing = editor?.remove
  const preview = editor && resolve(editor.ids)
  const current = groups?.find((group) => group.name === editor?.previous)
  const stale = editor?.previous && (!current || JSON.stringify(current.ids) !== JSON.stringify(editor.ids))
  const duplicate = groups?.some((group) => group !== current && fold(group.name) === fold(name))
  const title = adding ? 'Save group' : removing ? 'Remove group?' : editor ? 'Rename group' : 'Saved groups'
  useLayoutEffect(() => {
    const field = input.current
    if (field) {
      field.focus()
      field.select()
    } else heading.current?.focus()
  }, [editor])
  function change(next?: Editor) {
    edit(next)
    setError('')
    setName(next?.previous ?? '')
  }
  function goBack() {
    if (!editor || adding) back()
    else change()
  }
  function save() {
    if (!groups || !editor || stale || (!removing && (!name.trim() || duplicate))) return
    if (adding && preview?.warning) return
    const next = groups.filter((group) => group !== current)
    if (!removing) next.unshift({ name: name.trim(), ids: editor.ids })
    if (write(next)) change()
    else setError('Saved groups changed. Check the list and try again.')
  }
  return (
    <div
      className="map-saved-groups"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        goBack()
      }}
    >
      <header>
        <button
          type="button"
          aria-label={editor && !adding ? 'Back to saved groups' : 'Back to Find'}
          onClick={goBack}
        >
          <ArrowLeft size={16} aria-hidden />
        </button>
        <h3 ref={heading} tabIndex={-1}>
          {title}
        </h3>
        <button type="button" aria-label="Close agent search" onClick={close}>
          <X size={16} aria-hidden />
        </button>
      </header>
      {!groups ? (
        <p role="alert">Saved groups could not be read in this browser.</p>
      ) : editor && preview ? (
        <form
          key={title}
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          {removing ? (
            <p>
              Remove <strong dir="auto">{editor.previous}</strong> from this browser? Agents and the current
              map stay as they are.
            </p>
          ) : (
            <input
              ref={input}
              type="text"
              aria-label="Group name"
              maxLength={limit}
              autoComplete="off"
              placeholder="Group name"
              value={name}
              dir="auto"
              onChange={(event) => setName(event.target.value)}
            />
          )}
          <p className="map-group-members">{preview.names.join(', ')}</p>
          {preview.warning && <p className="map-group-warning">{preview.warning}</p>}
          {stale || error || duplicate ? (
            <p role="alert">
              {stale
                ? 'Group changed. Check the list and try again.'
                : error || 'That group name is already in use.'}
            </p>
          ) : (
            adding && <p>Only the group name and agent IDs are saved in this browser.</p>
          )}
          <div className="map-agent-picks">
            {editor.previous && !removing && !stale && (
              <button
                type="button"
                className="map-group-remove"
                onClick={() => change({ ...editor, remove: true })}
              >
                <Trash2 size={14} aria-hidden /> Remove
              </button>
            )}
            <button type="button" onClick={goBack}>
              Cancel
            </button>
            <button
              type="submit"
              className={removing ? 'map-group-remove' : 'map-show-agents'}
              disabled={
                !!stale || !!(adding && preview.warning) || (!removing && (!name.trim() || duplicate))
              }
            >
              {removing ? 'Remove group' : adding ? 'Save group' : 'Rename'}
            </button>
          </div>
        </form>
      ) : (
        <div className="map-group-list">
          <p role="status">
            {temporary
              ? 'Only available in this tab. Browser storage is unavailable.'
              : groups.length
                ? 'Saved in this browser. Only agents on this map appear.'
                : 'No saved groups in this project.'}
          </p>
          {groups.map((group) => {
            const { names, present, warning } = resolve(group.ids)
            return (
              <div className="map-group-row" key={group.name}>
                <div>
                  <strong dir="auto">{group.name}</strong>
                  {names.length > 0 && <p className="map-group-members">{names.join(', ')}</p>}
                  {warning && <p className="map-group-warning">{warning}</p>}
                </div>
                <button
                  type="button"
                  title="Rename or remove group"
                  aria-label={'Manage group ' + group.name}
                  onClick={() => change({ previous: group.name, ids: group.ids })}
                >
                  <Pencil size={14} aria-hidden />
                </button>
                <button
                  type="button"
                  className="map-group-show"
                  key={JSON.stringify(present)}
                  aria-label={'Show group ' + group.name}
                  aria-description={[names.join(', '), warning].filter(Boolean).join(' · ')}
                  disabled={!present.length}
                  onClick={() => show(present)}
                >
                  Show {present.length}
                </button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
