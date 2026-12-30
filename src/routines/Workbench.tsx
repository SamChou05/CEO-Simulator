import { useEffect, useId, useRef, useState } from 'react'
import { BookOpen, ChevronDown, Copy, History, Save, Sparkles, Trash2 } from 'lucide-react'
import { deskRequest, useSession } from '../desks/data'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import type { Account } from '../types'
import {
  blank,
  entryFields,
  fromEntry,
  initialVersion,
  inputLimit,
  inputsFor,
  outputLimit,
  restoreDraft,
  retiredFields,
  sameInputs,
  titleLimit,
  updateInput,
  validDraft,
  validText,
  validTitle,
  type Editor,
  type Entry,
  type Routine,
  type StoredDraft,
  type Version,
  type Writing,
} from './workbench/model'
import './workbench.css'

export type { Version } from './workbench/model'

type Suggestion = Writing & { inputs: string[]; revision: number }
type Props = {
  space: string
  routine: Routine
  entries: Entry[]
  accounts?: Account[]
  active: boolean
  versions?: Version[]
  onBusyChange?: (busy: boolean) => void
}
type Confirm = { action: 'clear' | 'replace' } | { action: 'open' | 'remove' | 'view'; entry: Entry }
type Notice = { text: string; error?: boolean }

const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function failure(error: unknown, fallback: string): Notice {
  return { text: error instanceof Error && error.message ? error.message : fallback, error: true }
}

export default function Workbench(props: Props) {
  return <RoutineEditor key={props.space} {...props} />
}

function RoutineEditor({
  space,
  routine: definition,
  entries,
  accounts,
  active,
  versions,
  onBusyChange,
}: Props) {
  const id = useId()
  const versioned = !!versions?.length
  const initial = versions?.find((version) => version.revision === 1) ?? initialVersion(definition)
  const current = versions?.[0] ?? initial
  const { revision, routine } = current
  // Read the original storage key so older tabs can recover their positional drafts.
  const [stored, write, temporary] = useSession<StoredDraft>(
    'relay:routine-draft:v1:' + space,
    blank,
    (value) => validDraft(value as StoredDraft | null),
  )
  const editor = restoreDraft(stored, initial)
  const inputs = inputsFor(editor, current)
  const retired = retiredFields(editor, current, versions ?? [])
  const [localEntries, setLocalEntries] = useState<Entry[]>([])
  const [removedIds, setRemovedIds] = useState<string[]>([])
  const [notice, setNotice] = useState<Notice>()
  const [staleRevision, setStaleRevision] = useState<number>()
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
  const reportBusy = useRef(onBusyChange)
  const selection = useDesignAccount(space, accounts)
  const incomingIds = new Set(entries.map((entry) => entry.id))
  // A refreshed workspace snapshot can arrive before it includes a local save or removal.
  const history = [...localEntries.filter((entry) => !incomingIds.has(entry.id)), ...entries].filter(
    (entry) => !removedIds.includes(entry.id),
  )
  const original =
    history.find((entry) => entry.id === editor.pending?.id) ??
    history.find((entry) => entry.id === editor.entryId)
  const versionOf = (entry: Entry) =>
    versioned ? versions?.find((version) => version.revision === (entry.revision ?? 1)) : initial
  const baseline = original && fromEntry(original, versionOf(original))
  const dirty =
    editor.title !== (baseline?.title ?? '') ||
    editor.output !== (baseline?.output ?? '') ||
    !sameInputs(inputs, inputsFor(baseline ?? blank, current))
  const hasContent = !!editor.title || !!editor.output || !!editor.fields.length
  const retiredDirty = retired.some(
    (field) => baseline?.fields.find(({ id }) => id === field.id)?.value !== field.value,
  )
  const busy = !!mutation || drafting || !!suggestion
  const stale = staleRevision === revision

  useEffect(() => {
    reportBusy.current = onBusyChange
    onBusyChange?.(busy)
  }, [busy, onBusyChange])

  useEffect(() => {
    const ids = new Set(entries.map((entry) => entry.id))
    setLocalEntries((rows) =>
      rows.some((entry) => ids.has(entry.id)) ? rows.filter((entry) => !ids.has(entry.id)) : rows,
    )
  }, [entries])

  useEffect(() => {
    return () => {
      draftJob.current?.abort()
      historyJob.current?.abort()
      reportBusy.current?.(false)
    }
  }, [])

  useEffect(() => {
    if (!active) setConfirm(undefined)
    if (!active || !confirm) return
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [active, confirm])

  function edit(patch: Partial<Pick<Editor, 'title' | 'output' | 'fields'>>) {
    write({ ...editor, ...patch, pending: undefined })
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
    write(entry ? fromEntry(entry, versionOf(entry)) : blank)
    if (entry) titleInput.current?.focus()
    else firstInput.current?.focus()
  }

  function switchEntry(entry?: Entry) {
    if (entry && versioned && (entry.revision ?? 1) !== revision) {
      setConfirm({ action: 'view', entry })
      return
    }
    if (dirty || retiredDirty || suggestion || drafting)
      setConfirm(entry ? { action: 'open', entry } : { action: 'clear' })
    else loadEntry(entry)
  }

  async function generate() {
    if (!active || selection.problem || draftJob.current || suggestion) return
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
      setSuggestion({ title: result.title, output: result.output, inputs, revision })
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
    if (!active || !dirty || stale || historyJob.current) return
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
    if (inputs.some((input) => !validText(input, inputLimit))) {
      setNotice({ text: 'Check the text in your input fields and try again.', error: true })
      return
    }
    const job = new AbortController()
    const entry = {
      id: editor.pending?.revision === revision ? editor.pending.id : crypto.randomUUID(),
      title: editor.title,
      inputs,
      output: editor.output,
    }
    historyJob.current = job
    // Keep the request ID with the draft so a lost response can be retried after a reload.
    write({ ...editor, pending: { id: entry.id, revision } })
    setNotice(undefined)
    setMutation('save')
    try {
      const { result } = await deskRequest(
        '/routines',
        { action: 'save', space, entry, ...(versioned ? { revision } : {}) },
        job.signal,
      )
      if (job.signal.aborted) return
      if (
        result?.id !== entry.id ||
        typeof result.createdAt !== 'number' ||
        !Number.isFinite(result.createdAt) ||
        (versioned && result.revision !== revision)
      )
        throw new Error('Relay could not confirm the save. Try saving again.')
      const saved = { ...entry, createdAt: result.createdAt, revision }
      setLocalEntries((rows) => [saved, ...rows.filter((row) => row.id !== saved.id)])
      write({ ...editor, entryId: entry.id, pending: undefined })
      setNotice({ text: 'Entry saved.' })
    } catch (error) {
      if (!job.signal.aborted) {
        const response = failure(error, 'Could not save this entry.')
        if (
          /\bstale (?:version|revision)\b|\b(?:workspace|routine|version) (?:has |was )?changed\b/i.test(
            response.text,
          )
        )
          setStaleRevision(revision)
        else setNotice(response)
      }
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
      setRemovedIds((ids) => [...ids, entry.id])
      setLocalEntries((rows) => rows.filter((row) => row.id !== entry.id))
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
  const viewed = confirm?.action === 'view' ? confirm.entry : undefined
  const targetTitle = confirm && 'entry' in confirm ? confirm.entry.title : ''

  const inputsPanel = (
    <section key="inputs" className="routine-panel routine-inputs" aria-labelledby={id + '-inputs'}>
      <h2 id={id + '-inputs'}>Inputs</h2>
      <div className="routine-fields">
        {routine.fields.map((label, index) => (
          <label key={current.fieldIds[index]}>
            <span>{label}</span>
            <textarea
              ref={index === 0 ? firstInput : undefined}
              rows={3}
              maxLength={inputLimit}
              value={inputs[index]}
              disabled={saving}
              onChange={(event) =>
                edit({
                  fields: updateInput(editor, current.fieldIds[index], label, event.target.value),
                })
              }
            />
          </label>
        ))}
      </div>
      <div className="routine-assist">
        <p id={id + '-disclosure'}>
          Drafting sends the routine name, instructions, field labels and current inputs to the selected Codex
          account.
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
  )

  const writingPanel = (
    <div key="writing" className="routine-writing">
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
          <button className="btn primary" type="submit" disabled={!!mutation || !dirty || stale}>
            <Save size={15} aria-hidden="true" /> {saving ? 'Saving…' : 'Save entry'}
          </button>
        </div>
        {temporary && (
          <p className="routine-message" role="status">
            This draft may be lost on reload. Copy any text you want to keep.
          </p>
        )}
        {stale && (
          <p className="routine-message" role="alert">
            This workspace has changed. Reload this page to get the latest version and save your draft.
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
          {suggestion.revision !== revision ? (
            <p className="routine-message">This draft used an earlier version of the workspace.</p>
          ) : (
            !sameInputs(inputs, suggestion.inputs) && (
              <p className="routine-message">Your inputs have changed since you requested this draft.</p>
            )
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
  )

  return (
    <section
      className="routine-workbench"
      aria-label="Routine workbench"
      data-layout={current.layout}
      data-accent={current.accent}
      hidden={!active}
    >
      <details className="routine-guidance">
        <summary>
          <BookOpen size={17} aria-hidden="true" />
          Routine instructions
          <ChevronDown className="routine-chevron" size={16} aria-hidden="true" />
        </summary>
        <p>{routine.instructions}</p>
      </details>

      <div className="routine-layout">
        {current.layout === 'writing-first' ? [writingPanel, inputsPanel] : [inputsPanel, writingPanel]}
      </div>

      {!!retired.length && (
        <section className="routine-panel routine-retired" aria-labelledby={id + '-retired'}>
          <h2 id={id + '-retired'}>Retired inputs</h2>
          <p className="routine-message">
            These draft values stay in this tab. Copy them to reuse them, or restore a version with these
            fields.
          </p>
          <div className="routine-fields">
            {retired.map(({ id, label, value }) => (
              <label key={id}>
                <span>{label}</span>
                <textarea readOnly rows={2} value={value} />
              </label>
            ))}
          </div>
        </section>
      )}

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
        {viewed ? (
          <>
            <h2 id={id + '-confirmation'}>Saved entry</h2>
            <h3>{viewed.title}</h3>
            <div className="routine-fields">
              {entryFields(viewed, versionOf(viewed)).map(({ label, value }) => (
                <label key={label}>
                  <span>{label}</span>
                  <textarea readOnly rows={2} value={value} />
                </label>
              ))}
              <label>
                <span>Output</span>
                <textarea readOnly rows={6} value={viewed.output} />
              </label>
            </div>
            <div className="routine-actions">
              <button className="btn" type="button" onClick={() => setConfirm(undefined)}>
                Close
              </button>
            </div>
          </>
        ) : (
          <>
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
          </>
        )}
      </dialog>
    </section>
  )
}
