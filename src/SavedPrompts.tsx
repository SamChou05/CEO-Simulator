import { createPortal } from 'react-dom'
import { useLayoutEffect, useRef, useState } from 'react'
import { Pencil, Plus, Search, SquareSlash, Star, Trash2, X } from 'lucide-react'
import { useLocalText } from './localDrafts'
import { newIntentKey } from './useIntentKey'
import {
  commandName,
  currentPrompt,
  expandPrompt,
  fieldNames,
  nameError,
  promptKey,
  readPrompts,
  sortedPrompts,
  type SavedPrompt,
} from './promptCommands'
import './saved-prompts.css'

export type PromptView =
  | { kind: 'library'; warning?: string }
  | { kind: 'edit'; body: string; original?: SavedPrompt }
  | { kind: 'fill'; prompt: SavedPrompt; argument?: string }
  | { kind: 'annotate'; quote: string; author: string }

type Props = {
  initial?: PromptView
  close: () => void
  insert?: (body: string) => boolean
}

export function SavedPrompts({ initial = { kind: 'library' }, close, insert }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const library = useLocalText(promptKey)
  const entries = readPrompts(library.text)
  const [view, show] = useState(initial)
  const [query, search] = useState('')
  const [removing, remove] = useState<string>()
  const [notice, report] = useState(initial.kind === 'library' ? initial.warning : undefined)
  const [discard, ask] = useState(false)
  const dirty = useRef(false)
  const rows = sortedPrompts(entries ?? []).filter((row) =>
    ('/' + row.name + ' ' + row.body).toLowerCase().includes(query.trim().toLowerCase()),
  )
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector<HTMLElement>('[data-first]')?.focus()
  }, [view])
  function visit(next: PromptView) {
    dirty.current = false
    ask(false)
    report(undefined)
    remove(undefined)
    show(next)
  }
  function leave() {
    if (dirty.current && !discard) {
      dialog.current?.scrollTo(0, 0)
      ask(true)
      return
    }
    if (view.kind !== 'library' && initial.kind === 'library') visit({ kind: 'library' })
    else close()
  }
  function write(original?: SavedPrompt, updated?: SavedPrompt) {
    let ok = false
    library.updateText((raw) => {
      const latest = readPrompts(raw)
      if (!latest || (original && !latest.some((row) => JSON.stringify(row) === JSON.stringify(original)))) {
        report('This prompt changed elsewhere. Reopen it to review the latest version.')
        return raw
      }
      const rest = latest.filter((row) => row.id !== original?.id)
      if (updated && rest.some((row) => row.name === updated.name)) {
        report('/' + updated.name + ' is already saved. Choose another command.')
        return raw
      }
      ok = true
      if (updated) rest.push(updated)
      return rest.length ? JSON.stringify(rest) : ''
    })
    if (ok) {
      remove(undefined)
      report(undefined)
    }
    return ok
  }
  function apply(body: string, prompt?: SavedPrompt) {
    if (prompt && !currentPrompt(prompt)) return report('This prompt changed elsewhere. Choose it again.')
    if (!insert?.(body))
      return report('The draft changed or delivery is pending. Reopen the prompt to try again.')
    close()
  }
  const title =
    view.kind === 'library'
      ? 'Saved prompts'
      : view.kind === 'edit'
        ? view.original
          ? 'Edit prompt'
          : 'New prompt'
        : view.kind === 'fill'
          ? '/' + view.prompt.name
          : 'Annotate reply'
  return createPortal(
    <dialog
      ref={dialog}
      className="sp-dialog"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        leave()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          if (!e.repeat) {
            if (discard) ask(false)
            else leave()
          }
        }
      }}
    >
      <div className="sp-shell">
        <div className="sp-title">
          <SquareSlash size={20} />
          <h2>{title}</h2>
          <button type="button" aria-label="Close saved prompts" onClick={leave}>
            <X size={18} />
          </button>
        </div>
        {library.temporary && <p role="status">Storage unavailable. Changes only last in this tab.</p>}
        {!entries && <p role="alert">Saved prompts could not be read. Existing data has been left intact.</p>}
        {notice && <p role={notice.startsWith('Saved /') ? 'status' : 'alert'}>{notice}</p>}
        {discard && (
          <div className="sp-buttons" role="alert">
            Discard changes?
            <button onClick={() => ask(false)}>Keep editing</button>
            <button onClick={leave}>Discard</button>
          </div>
        )}
        {view.kind === 'library' && (
          <>
            <p>Save a prompt once and type its slash command in any chat in this browser.</p>
            <div className="sp-tools">
              <label>
                <Search size={15} />
                <input
                  type="search"
                  aria-label="Search saved prompts"
                  data-first
                  placeholder="Search prompts"
                  value={query}
                  onChange={(e) => {
                    search(e.target.value)
                    remove(undefined)
                  }}
                />
              </label>
              <button
                className="sp-primary"
                disabled={!entries}
                onClick={() => visit({ kind: 'edit', body: '' })}
              >
                <Plus size={16} />
                New prompt
              </button>
            </div>
            {!rows.length && (
              <div className="sp-empty">
                {query ? 'No matching prompts.' : 'Try /cleanup or /code-review for instructions you reuse.'}
              </div>
            )}
            <div className="sp-list">
              {rows.map((row) => (
                <div key={row.id} className="sp-row">
                  <button
                    aria-label={'Favorite /' + row.name}
                    aria-pressed={row.favorite}
                    title="Show first in the slash menu"
                    onClick={() => write(row, { ...row, favorite: !row.favorite })}
                  >
                    <Star size={15} fill={row.favorite ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    className="sp-summary"
                    onClick={() =>
                      insert
                        ? visit({ kind: 'fill', prompt: row })
                        : visit({ kind: 'edit', body: row.body, original: row })
                    }
                  >
                    <strong>/{row.name}</strong>
                    <span>{row.body}</span>
                  </button>
                  <button
                    aria-label={'Edit /' + row.name}
                    title="Edit prompt"
                    onClick={() => visit({ kind: 'edit', body: row.body, original: row })}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    aria-label={'Delete /' + row.name}
                    title="Delete prompt"
                    onClick={() => remove(row.id)}
                  >
                    <Trash2 size={15} />
                  </button>
                  {removing === row.id && (
                    <div className="sp-buttons">
                      Delete /{row.name}?<button onClick={() => remove(undefined)}>Cancel</button>
                      <button onClick={() => write(row)}>Delete</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
        {view.kind === 'edit' && (
          <PromptEditor
            view={view}
            cancel={leave}
            changed={() => {
              dirty.current = true
              report(undefined)
            }}
            save={(row) => {
              if (!write(view.original, row)) return
              search('')
              visit({ kind: 'library' })
              report('Saved /' + row.name + '.')
            }}
          />
        )}
        {view.kind === 'fill' && (
          <FillPrompt
            view={view}
            cancel={leave}
            changed={() => {
              dirty.current = true
            }}
            insert={apply}
          />
        )}
        {view.kind === 'annotate' && (
          <Annotation
            view={view}
            rows={rows}
            cancel={leave}
            changed={() => {
              dirty.current = true
            }}
            insert={apply}
          />
        )}
      </div>
    </dialog>,
    document.body,
  )
}

type FormProps = { cancel: () => void; changed: () => void }
function PromptEditor({
  view,
  cancel,
  changed,
  save,
}: FormProps & { view: Extract<PromptView, { kind: 'edit' }>; save: (row: SavedPrompt) => void }) {
  const [name, setName] = useState(view.original?.name ?? '')
  const [body, setBody] = useState(view.body)
  const [fields, setFields] = useState(!fieldNames(view.body).length || (view.original?.fields ?? true))
  const normalized = commandName(name)
  const problem = nameError(normalized)
  const names = fieldNames(body)
  return (
    <form
      onChange={changed}
      onSubmit={(event) => {
        event.preventDefault()
        if (!problem && body.trim())
          save({
            id: view.original?.id ?? newIntentKey(),
            name: normalized,
            body,
            fields: !!names.length && fields,
            favorite: view.original?.favorite ?? false,
          })
      }}
    >
      <label>
        Slash command
        <div className="sp-name">
          <span>/</span>
          <input
            data-first
            aria-label="Slash command"
            autoComplete="off"
            spellCheck={false}
            placeholder="code-review"
            value={name}
            onChange={(e) => setName(e.target.value.replace(/^\//, ''))}
          />
        </div>
      </label>
      {name && problem && <p role="alert">{problem}</p>}
      <label>
        Prompt
        <textarea
          aria-label="Prompt"
          placeholder="Paste or write the instructions you want to reuse…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={8}
        />
      </label>
      {names.length ? (
        <label className="sp-check">
          <input type="checkbox" checked={fields} onChange={(e) => setFields(e.target.checked)} />
          Ask for values when inserting · {names.join(', ')}
        </label>
      ) : (
        <p>
          Use <code>{'{{topic}}'}</code> for a value you fill in each time.
        </p>
      )}
      <p>
        Available across projects in this browser. Review pasted instructions and remove secrets before
        saving.
      </p>
      <div className="sp-buttons">
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button className="sp-primary" disabled={!!problem || !body.trim()}>
          Save prompt
        </button>
      </div>
    </form>
  )
}

type InsertProps = FormProps & { insert: (body: string, prompt?: SavedPrompt) => void }
function FillPrompt({
  view,
  insert,
  cancel,
  changed,
}: InsertProps & { view: Extract<PromptView, { kind: 'fill' }> }) {
  const { prompt, argument } = view
  const names = prompt.fields ? fieldNames(prompt.body) : []
  const [values, set] = useState(() => new Map(names.length && argument ? [[names[0], argument]] : []))
  const body = expandPrompt(prompt, values, argument)
  return (
    <form
      onChange={changed}
      onSubmit={(e) => {
        e.preventDefault()
        if (names.every((name) => values.get(name)?.trim())) insert(body, prompt)
      }}
    >
      {names.map((name, i) => (
        <label key={name}>
          {name}
          <input
            data-first={i === 0 || undefined}
            required
            value={values.get(name) ?? ''}
            onChange={(e) => set(new Map(values).set(name, e.target.value))}
          />
        </label>
      ))}
      <p>Preview</p>
      <pre>{body}</pre>
      <div className="sp-buttons">
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button
          data-first={!names.length || undefined}
          className="sp-primary"
          disabled={names.some((name) => !values.get(name)?.trim())}
        >
          Insert into chat
        </button>
      </div>
    </form>
  )
}

function Annotation({
  view,
  rows,
  cancel,
  changed,
  insert,
}: InsertProps & { view: Extract<PromptView, { kind: 'annotate' }>; rows: SavedPrompt[] }) {
  const [comment, set] = useState('')
  return (
    <form
      onChange={changed}
      onSubmit={(e) => {
        e.preventDefault()
        if (comment.trim())
          insert('> ' + view.author + ' wrote\n' + view.quote.replace(/^/gm, '> ') + '\n\n' + comment)
      }}
    >
      <p>From {view.author}</p>
      <pre>{view.quote}</pre>
      {rows.length > 0 && (
        <label>
          Append a saved prompt
          <select
            value=""
            onChange={(e) => {
              const prompt = rows.find((row) => row.id === e.target.value)
              if (prompt && currentPrompt(prompt)) set((comment ? comment + '\n\n' : '') + prompt.body)
            }}
          >
            <option value="">Choose a prompt</option>
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                /{row.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Feedback
        <textarea
          data-first
          value={comment}
          onChange={(e) => set(e.target.value)}
          placeholder="What would you like the agent to revisit?"
          rows={4}
        />
      </label>
      <div className="sp-buttons">
        <button type="button" onClick={cancel}>
          Cancel
        </button>
        <button className="sp-primary" disabled={!comment.trim()}>
          Add to draft
        </button>
      </div>
    </form>
  )
}
