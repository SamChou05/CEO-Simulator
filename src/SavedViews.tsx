import { useState } from 'react'
import { Bookmark, BookmarkPlus, Pencil, Trash2, X } from 'lucide-react'
import type { SavedView, ViewFilters, WorkspacePrefs } from './preferences'
import { sameRuns } from './missions/runSelection'
import type { Page } from './Work'

type Props = {
  ui: WorkspacePrefs
  page: Page
  current: ViewFilters
  apply: (view: ViewFilters) => void
}

export function SavedViews({ ui, page, current, apply }: Props) {
  const views = ui.prefs.savedViews
  const options = views.filter((v) => v.page === page)
  const [name, setName] = useState('')
  const [editor, setEditor] = useState<{ view?: SavedView }>()
  const [removing, setRemoving] = useState(false)
  function edit(view?: SavedView) {
    setRemoving(false)
    setEditor({ view })
    setName(view?.name || '')
  }
  const conflict = options.some(
    (v) => v.name.toLowerCase() === name.trim().toLowerCase() && v.id !== editor?.view?.id,
  )
  const reset = { query: '', agent: '', selection: 'all', filter: page === 'inbox' ? 'Open' : 'All' }
  const same = (v: ViewFilters) =>
    sameRuns(v.runs, current.runs) &&
    v.agent === current.agent &&
    v.agentProject === current.agentProject &&
    v.selection === current.selection &&
    v.filter === current.filter &&
    v.query === current.query
  function save() {
    if (conflict || !name.trim()) return
    const view = { id: editor?.view?.id || crypto.randomUUID(), name: name.trim(), page, ...current }
    ui.update({
      savedViews: editor?.view ? views.map((v) => (v.id === view.id ? view : v)) : [...views, view],
    })
    setEditor(undefined)
  }
  return (
    <>
      <button className="btn save-view" title="Save this combination of filters" onClick={() => edit()}>
        <BookmarkPlus size={15} />
        Save view
      </button>
      {(options.length > 0 || !same(reset)) && (
        <div className="saved-views">
          {options.map((v) => (
            <div key={v.id} className={'view-chip ' + (same(v) ? 'active' : '')}>
              <button
                title={v.name}
                aria-pressed={same(v)}
                onClick={() => {
                  apply(v)
                  setEditor(undefined)
                }}
              >
                <Bookmark size={13} />
                <span>{v.name}</span>
              </button>
              <button aria-label={'Edit view ' + v.name} title="Edit view" onClick={() => edit(v)}>
                <Pencil size={12} />
              </button>
            </div>
          ))}
          {!same(reset) && (
            <button
              className="link"
              onClick={() => {
                apply(reset)
                setEditor(undefined)
              }}
            >
              <X size={13} />
              Clear filters
            </button>
          )}
        </div>
      )}
      {editor && (
        <form
          className="save-view-form"
          onSubmit={(e) => {
            e.preventDefault()
            save()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              setEditor(undefined)
            }
          }}
        >
          <input
            autoFocus
            required
            maxLength={60}
            placeholder="View name"
            aria-label="View name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn primary" disabled={!!conflict || !name.trim()}>
            {editor.view ? 'Update view' : 'Save'}
          </button>
          <button className="btn" type="button" onClick={() => setEditor(undefined)}>
            Cancel
          </button>
          {editor.view && (
            <button
              type="button"
              className="btn"
              aria-label={removing ? 'Confirm delete' : 'Delete view'}
              onClick={() => {
                if (!removing) {
                  setRemoving(true)
                  return
                }
                ui.update({ savedViews: views.filter((v) => v.id !== editor.view?.id) })
                setEditor(undefined)
              }}
            >
              <Trash2 size={14} />
              {removing ? 'Confirm delete' : ''}
            </button>
          )}
          <small>
            {conflict
              ? 'Choose a different name for this view.'
              : editor.view
                ? 'Updating replaces this view with the filters shown above.'
                : 'Save the current filters on this device. Open the view here or in Quick search.'}
          </small>
        </form>
      )}
    </>
  )
}
