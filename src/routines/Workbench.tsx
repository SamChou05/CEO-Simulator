import { useEffect, useId, useRef, useState } from 'react'
import { BookOpen, ChevronDown, Copy, History, Save, Sparkles, Trash2 } from 'lucide-react'
import { deskRequest, useSession } from '../desks/data'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import type { Account } from '../types'
import './workbench.css'

type Routine = { name: string; instructions: string; fields: string[] }
type Writing = { title: string; output: string }
type Entry = Writing & { id: string; inputs: string[]; createdAt: number }
type Editor = Writing & { inputs: string[]; entryId?: string; saveId?: string }
type Suggestion = Writing & { inputs: string[] }
type Props = {
  space: string
  routine: Routine
  entries: Entry[]
  accounts?: Account[]
  active: boolean
}
type Confirm = { action: 'clear' | 'replace' } | { action: 'open' | 'remove'; entry: Entry }
type Notice = { text: string; error?: boolean }

const titleLimit = 160
const inputLimit = 8000
const outputLimit = 16000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function validText(value: string, limit: number) {
  return value.length <= limit && !/[\0\uD800-\uDFFF]/u.test(value)
}

function validTitle(value: string) {
  return !!value.trim() && validText(value, titleLimit) && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
}

function validEditor(value: Editor | null, count: number) {
  return (
    typeof value?.title === 'string' &&
    value.title.length <= titleLimit &&
    typeof value.output === 'string' &&
    value.output.length <= outputLimit &&
    Array.isArray(value.inputs) &&
    value.inputs.length === count &&
    value.inputs.every((input) => typeof input === 'string' && input.length <= inputLimit) &&
    [value.entryId, value.saveId].every((id) => id === undefined || (typeof id === 'string' && uuid.test(id)))
  )
}

function fromEntry({ id, title, output, inputs }: Entry): Editor {
  return { entryId: id, title, output, inputs }
}

function sameInputs(a: string[], b: string[]) {
  return a.length === b.length && a.every((value, i) => value === b[i])
}

function failure(error: unknown, fallback: string): Notice {
  return { text: error instanceof Error && error.message ? error.message : fallback, error: true }
}

export default function Workbench(props: Props) {
  return <RoutineEditor key={props.space} {...props} />
}

function RoutineEditor({ space, routine, entries, accounts, active }: Props) {
  const id = useId()
  const blank = { title: '', output: '', inputs: routine.fields.map(() => '') }
  const [editor, write, temporary] = useSession<Editor>('relay:routine-draft:v1:' + space, blank, (value) =>
    validEditor(value as Editor | null, routine.fields.length),
  )
  const [history, setHistory] = useState(entries)
  const [notice, setNotice] = useState<Notice>()
  const [historyNotice, setHistoryNotice] = useState<Notice>()
  const [assistNotice, setAssistNotice] = useState<Notice>()
  const [suggestion, setSuggestion] = useState<Suggestion>()
  const [drafting, setDrafting] = useState(false)
  const [mutation, setMutation] = useState<'save' | 'remove'>()
  const [confirm, setConfirm] = useState<Confirm>()
  const draftJob = useRef<AbortController | null>(null)
  const historyJob = useRef<AbortController | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const firstInput = useRef<HTMLTextAreaElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const outputInput = useRef<HTMLTextAreaElement>(null)
  const preview = useRef<HTMLElement>(null)
  const selection = useDesignAccount(space, accounts)
  const original =
    history.find((entry) => entry.id === editor.saveId) ??
    history.find((entry) => entry.id === editor.entryId)
  const hasContent = !!editor.title || !!editor.output || editor.inputs.some(Boolean)
  const dirty = original
    ? editor.title !== original.title ||
      editor.output !== original.output ||
      !sameInputs(editor.inputs, original.inputs)
    : hasContent

  useEffect(() => {
    return () => {
      draftJob.current?.abort()
      historyJob.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!active) setConfirm(undefined)
    if (!active || !confirm) return
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [active, confirm])

  function edit(patch: Partial<Writing> & { inputs?: string[] }) {
    write({ ...editor, ...patch, saveId: undefined })
    setNotice(undefined)
  }

  function cancelDraft() {
    draftJob.current?.abort()
    draftJob.current = null
    setDrafting(false)
  }

  function loadEntry(entry?: Entry) {
    dialog.current?.close()
    cancelDraft()
    setSuggestion(undefined)
    setAssistNotice(undefined)
    setNotice(undefined)
    write(entry ? fromEntry(entry) : blank)
    if (entry) titleInput.current?.focus()
    else firstInput.current?.focus()
  }

  function switchEntry(entry?: Entry) {
    if (dirty || suggestion || drafting) setConfirm(entry ? { action: 'open', entry } : { action: 'clear' })
    else loadEntry(entry)
  }

  async function generate() {
    if (!active || selection.problem || draftJob.current || suggestion) return
    const { inputs } = editor
    if (inputs.some((input) => !validText(input, inputLimit))) {
      setAssistNotice({ text: 'Check the text in your input fields and try again.', error: true })
      return
    }
    const job = new AbortController()
    draftJob.current = job
    setDrafting(true)
    setAssistNotice(undefined)
    try {
      const { result } = await deskRequest(
        '/routine-assist',
        { mode: 'draft', routine, inputs, account: selection.account },
        job.signal,
      )
      if (job.signal.aborted) return
      if (
        typeof result?.title !== 'string' ||
        !validTitle(result.title) ||
        typeof result.output !== 'string' ||
        !result.output.trim() ||
        !validText(result.output, outputLimit)
      ) {
        throw new Error('Codex returned an incomplete draft. Try again or write your entry here.')
      }
      setSuggestion({ title: result.title, output: result.output, inputs })
      setAssistNotice({ text: 'Codex draft ready to review.' })
    } catch (error) {
      if (!job.signal.aborted) setAssistNotice(failure(error, 'Could not draft with Codex.'))
    } finally {
      if (draftJob.current === job) {
        draftJob.current = null
        setDrafting(false)
      }
    }
  }

  function applySuggestion() {
    if (!suggestion) return
    dialog.current?.close()
    edit({ title: suggestion.title, output: suggestion.output })
    setSuggestion(undefined)
    setAssistNotice(undefined)
    titleInput.current?.focus()
  }

  async function saveEntry() {
    if (!active || !dirty || historyJob.current) return
    if (!validTitle(editor.title)) {
      setNotice({ text: 'Enter a title using plain text on one line.', error: true })
      titleInput.current?.focus()
      return
    }
    if (!editor.output.trim() || !validText(editor.output, outputLimit)) {
      setNotice({ text: 'Enter text in the output field.', error: true })
      outputInput.current?.focus()
      return
    }
    if (editor.inputs.some((input) => !validText(input, inputLimit))) {
      setNotice({ text: 'Check the text in your input fields and try again.', error: true })
      return
    }
    const job = new AbortController()
    const entry = {
      id: editor.saveId ?? crypto.randomUUID(),
      title: editor.title,
      inputs: editor.inputs,
      output: editor.output,
    }
    historyJob.current = job
    // Keep the request ID with the draft so a lost response can be retried after a reload.
    write({ ...editor, saveId: entry.id })
    setNotice(undefined)
    setMutation('save')
    try {
      const { result } = await deskRequest('/routines', { action: 'save', space, entry }, job.signal)
      if (job.signal.aborted) return
      if (
        result?.id !== entry.id ||
        typeof result.createdAt !== 'number' ||
        !Number.isFinite(result.createdAt)
      )
        throw new Error('Relay could not confirm the save. Try saving again.')
      const saved = { ...entry, createdAt: result.createdAt }
      setHistory((rows) =>
        [saved, ...rows.filter((row) => row.id !== saved.id)].sort((a, b) => b.createdAt - a.createdAt),
      )
      write(fromEntry(saved))
      setNotice({ text: 'Entry saved.' })
    } catch (error) {
      if (!job.signal.aborted) setNotice(failure(error, 'Could not save this entry.'))
    } finally {
      if (historyJob.current === job) {
        historyJob.current = null
        setMutation(undefined)
      }
    }
  }

  async function removeEntry(entry: Entry) {
    if (!active || historyJob.current) return
    const job = new AbortController()
    historyJob.current = job
    setMutation('remove')
    setHistoryNotice(undefined)
    try {
      const { result } = await deskRequest('/routines', { action: 'remove', space, id: entry.id }, job.signal)
      if (job.signal.aborted) return
      if (result?.id !== entry.id) throw new Error('Relay could not confirm the removal.')
      setHistory((rows) => rows.filter((row) => row.id !== entry.id))
      setHistoryNotice({ text: 'Entry removed from history.' })
    } catch (error) {
      if (!job.signal.aborted) setHistoryNotice(failure(error, 'Could not remove this entry.'))
    } finally {
      if (historyJob.current === job) {
        historyJob.current = null
        setMutation(undefined)
      }
    }
  }

  async function copyOutput() {
    try {
      await navigator.clipboard.writeText(editor.output)
      setNotice({ text: 'Output copied.' })
    } catch {
      outputInput.current?.focus()
      outputInput.current?.select()
      setNotice({ text: 'Output selected. Use your copy shortcut to copy it.' })
    }
  }

  function finishConfirmation() {
    if (!confirm) return
    setConfirm(undefined)
    switch (confirm.action) {
      case 'clear':
        loadEntry()
        break
      case 'open':
        loadEntry(confirm.entry)
        break
      case 'replace':
        applySuggestion()
        break
      case 'remove':
        void removeEntry(confirm.entry)
        break
    }
  }

  const saving = mutation === 'save'
  const replacing = confirm?.action === 'replace'
  const removing = confirm?.action === 'remove'
  const opening = confirm?.action === 'open'
  const targetTitle = confirm && 'entry' in confirm ? confirm.entry.title : ''

  return (
    <section className="routine-workbench" aria-label="Routine workbench" hidden={!active}>
      <details className="routine-guidance">
        <summary>
          <BookOpen size={17} aria-hidden="true" />
          Routine instructions
          <ChevronDown className="routine-chevron" size={16} aria-hidden="true" />
        </summary>
        <p>{routine.instructions}</p>
      </details>

      <div className="routine-layout">
        <section className="routine-panel routine-inputs" aria-labelledby={id + '-inputs'}>
          <h2 id={id + '-inputs'}>Inputs</h2>
          <div className="routine-fields">
            {routine.fields.map((label, index) => (
              <label key={label}>
                <span>{label}</span>
                <textarea
                  ref={index === 0 ? firstInput : undefined}
                  rows={3}
                  maxLength={inputLimit}
                  value={editor.inputs[index]}
                  disabled={saving}
                  onChange={(event) =>
                    edit({
                      inputs: editor.inputs.map((value, i) => (i === index ? event.target.value : value)),
                    })
                  }
                />
              </label>
            ))}
          </div>
          <div className="routine-assist">
            <p id={id + '-disclosure'}>
              Drafting sends the routine name, instructions, field labels and current inputs to the selected
              Codex account.
            </p>
            <div className="routine-actions">
              <DesignAccount selection={selection} disabled={drafting} />
              {drafting ? (
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    cancelDraft()
                    setAssistNotice({ text: 'Draft request canceled.' })
                  }}
                >
                  Cancel draft
                </button>
              ) : suggestion ? (
                <button className="btn" type="button" onClick={() => preview.current?.focus()}>
                  Review draft
                </button>
              ) : (
                <button
                  className="btn routine-draft-button"
                  type="button"
                  aria-describedby={id + '-disclosure'}
                  disabled={!!selection.problem || saving}
                  onClick={generate}
                >
                  <Sparkles size={15} aria-hidden="true" /> Draft with Codex
                </button>
              )}
            </div>
            {drafting && <p role="status">Drafting with Codex…</p>}
            {selection.problem && <p>{selection.problem}</p>}
            {assistNotice && <p role={assistNotice.error ? 'alert' : 'status'}>{assistNotice.text}</p>}
          </div>
        </section>

        <div className="routine-writing">
          <form
            className="routine-panel routine-entry"
            aria-labelledby={id + '-entry'}
            onSubmit={(event) => {
              event.preventDefault()
              void saveEntry()
            }}
          >
            <header className="routine-panel-heading">
              <h2 id={id + '-entry'}>Entry</h2>
              {original && !dirty && <span className="routine-state">Saved</span>}
              {dirty && <span className="routine-state">Unsaved</span>}
            </header>
            <div className="routine-fields">
              <label>
                <span>Entry title</span>
                <input
                  ref={titleInput}
                  value={editor.title}
                  maxLength={titleLimit}
                  required
                  disabled={saving}
                  onChange={(event) => edit({ title: event.target.value })}
                />
              </label>
              <label>
                <span>Output</span>
                <textarea
                  ref={outputInput}
                  rows={12}
                  maxLength={outputLimit}
                  value={editor.output}
                  required
                  disabled={saving}
                  onChange={(event) => edit({ output: event.target.value })}
                />
              </label>
            </div>
            <div className="routine-actions routine-editor-actions">
              <button
                className="btn"
                type="button"
                disabled={!!mutation || !hasContent}
                onClick={() => switchEntry()}
              >
                Clear for next
              </button>
              <button className="btn" type="button" disabled={!editor.output || saving} onClick={copyOutput}>
                <Copy size={15} aria-hidden="true" /> Copy output
              </button>
              <button className="btn primary" type="submit" disabled={!!mutation || !dirty}>
                <Save size={15} aria-hidden="true" /> {saving ? 'Saving…' : 'Save entry'}
              </button>
            </div>
            {temporary && (
              <p className="routine-message" role="status">
                This draft may be lost on reload. Save the entry to keep it.
              </p>
            )}
            {notice && (
              <p className="routine-message" role={notice.error ? 'alert' : 'status'}>
                {notice.text}
              </p>
            )}
          </form>
          {suggestion && (
            <section
              className="routine-panel routine-preview"
              ref={preview}
              tabIndex={-1}
              aria-labelledby={id + '-preview'}
            >
              <h2 id={id + '-preview'}>
                <Sparkles size={16} aria-hidden="true" /> Codex draft
              </h2>
              {!sameInputs(editor.inputs, suggestion.inputs) && (
                <p className="routine-message">Your inputs have changed since you requested this draft.</p>
              )}
              <h3>{suggestion.title}</h3>
              <p className="routine-preview-output">{suggestion.output}</p>
              <div className="routine-actions">
                <button
                  className="btn"
                  type="button"
                  onClick={() => {
                    setSuggestion(undefined)
                    setAssistNotice(undefined)
                  }}
                >
                  Dismiss draft
                </button>
                <button
                  className="btn primary"
                  type="button"
                  disabled={saving}
                  onClick={() => {
                    if (editor.title || editor.output) setConfirm({ action: 'replace' })
                    else applySuggestion()
                  }}
                >
                  Use draft
                </button>
              </div>
            </section>
          )}
        </div>
      </div>

      <section className="routine-history" aria-labelledby={id + '-history'}>
        <h2 id={id + '-history'}>
          <History size={17} aria-hidden="true" /> History
        </h2>
        {history.length ? (
          <ul>
            {history.map((entry) => {
              const date = new Date(entry.createdAt)
              return (
                <li key={entry.id}>
                  <button
                    className="routine-open"
                    type="button"
                    aria-label={'Open ' + entry.title}
                    aria-current={entry.id === original?.id ? 'true' : undefined}
                    disabled={!!mutation}
                    onClick={() => switchEntry(entry)}
                  >
                    <strong>{entry.title}</strong>
                    <time dateTime={date.toISOString()}>{dates.format(date)}</time>
                  </button>
                  <button
                    className="btn routine-remove"
                    type="button"
                    aria-label={'Remove ' + entry.title}
                    disabled={!!mutation}
                    onClick={() => setConfirm({ action: 'remove', entry })}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </li>
              )
            })}
          </ul>
        ) : (
          <p className="routine-empty">Saved entries will appear here.</p>
        )}
        {historyNotice && (
          <p className="routine-message" role={historyNotice.error ? 'alert' : 'status'}>
            {historyNotice.text}
          </p>
        )}
      </section>

      <dialog
        ref={dialog}
        className="routine-dialog"
        aria-labelledby={id + '-confirmation'}
        onCancel={(event) => {
          event.preventDefault()
          setConfirm(undefined)
        }}
      >
        <h2 id={id + '-confirmation'}>
          {removing
            ? 'Remove saved entry?'
            : replacing
              ? 'Replace title and output?'
              : opening
                ? 'Open saved entry?'
                : 'Clear this draft?'}
        </h2>
        <p>
          {removing
            ? `“${targetTitle}” will be removed from history.`
            : replacing
              ? 'Use the Codex draft in place of the current title and output.'
              : opening
                ? `Open “${targetTitle}” and discard the current draft.`
                : 'Discard the current draft and start a new entry.'}
        </p>
        <div className="routine-actions">
          <button className="btn" type="button" onClick={() => setConfirm(undefined)}>
            Cancel
          </button>
          <button className="btn primary" type="button" onClick={finishConfirmation}>
            {removing
              ? 'Remove entry'
              : replacing
                ? 'Replace with draft'
                : opening
                  ? 'Open entry'
                  : 'Clear draft'}
          </button>
        </div>
      </dialog>
    </section>
  )
}
