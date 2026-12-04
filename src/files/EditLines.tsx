import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Download, FileDiff, PencilLine, Pilcrow, Trash2 } from 'lucide-react'
import { displayKey } from '../preferences'
import { useDockedHandoff } from '../useDockedHandoff'
import { assignment, changed, editPatch, editRows, problem, type Edit } from './edit'
import { unchanged, type Preview } from './excerpts'
import { captureRange, type CapturedExcerpt } from './provenance'
import { lineFingerprint } from './lineFingerprint'
import './edit.css'

export type EditTools = {
  read: () => Promise<Preview>
  draft: (item: CapturedExcerpt, proposal: { edit: Edit; hash: string }) => void
  goal?: string
  unavailable: boolean
}
type Props = {
  tools: EditTools
  edit: Edit
  foreground: boolean
  change: (edit: Edit) => void
  close: (discard: boolean) => void
}

function download(patch: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([patch], { type: 'text/plain' }))
  link.download = 'relay-edit.patch'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30000)
}

export default function EditLines({ tools, edit, foreground, change, close }: Props) {
  const { pick, text, note, remove, apply } = edit
  const { start, end, source } = pick
  const editor = useRef<HTMLElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const numbers = useRef<HTMLDivElement>(null)
  const deletion = useRef<HTMLInputElement>(null)
  const diff = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState(2)
  const [whitespace, mark] = useState(false)
  const [preview, show] = useState(false)
  const [discard, confirm] = useState(false)
  const [action, check] = useState<'download' | 'draft'>()
  const [error, fail] = useState('')
  const handoff = useDockedHandoff(editor, !!action)
  const dirty = changed(edit)
  const warning = problem(edit)
  const rows = useMemo(() => (preview && !warning ? editRows(edit) : []), [preview, edit, warning])
  const patch = useMemo(() => (rows.length ? editPatch(edit, rows) : undefined), [rows, edit])
  const task = assignment(edit, tools.goal)
  const count = text.length > 12000 ? 0 : text.split('\n', 501).length

  useLayoutEffect(() => {
    if (discard) return
    if (preview) diff.current?.focus()
    else if (input.current?.disabled) deletion.current?.focus()
    else input.current?.focus()
  }, [preview, discard])

  // Do not open a draft or download from a hidden tab, a retired checkout,
  // a changed proposal or a dock the author left while the read was pending.
  const read = useEffectEvent(() => tools.read())
  const finish = useEffectEvent((item: CapturedExcerpt, hash: string) => {
    if (
      !foreground ||
      !preview ||
      tools.unavailable ||
      !handoff.current ||
      !editor.current?.getClientRects().length
    )
      return
    if (action === 'download' && patch) download(patch)
    else if (action === 'draft') tools.draft(item, { edit, hash })
  })
  useEffect(() => {
    if (!action) return
    if (!foreground || !preview || tools.unavailable) {
      check(undefined)
      return
    }
    let active = true
    async function verify() {
      try {
        const [range, hash] = await Promise.all([
          captureRange(pick),
          lineFingerprint({ path: source.path, start, end }, source),
        ])
        if (!active) return
        const fresh = await read()
        if (!active) return
        if (!unchanged(source, fresh)) throw new Error()
        finish({ ...pick, range }, hash)
      } catch {
        if (active) fail('The file changed or could not be verified. Copy your edit before refreshing Files.')
      } finally {
        if (active) check(undefined)
      }
    }
    fail('')
    verify()
    return () => {
      active = false
    }
  }, [action, edit, foreground, preview, tools.unavailable])

  function back() {
    if (discard) confirm(false)
    else if (preview) {
      check(undefined)
      show(false)
      fail('')
    } else close(!dirty && !note)
  }

  return (
    <section
      className="files-editor"
      aria-label="Edit selected lines"
      ref={editor}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.defaultPrevented) return
        if (!preview && !discard && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault()
          if (!warning && !tools.unavailable) show(true)
          return
        }
        if (e.key !== 'Escape') return
        e.preventDefault()
        back()
      }}
    >
      <div className="files-editor-tools">
        <button
          className="icon-btn"
          aria-label={preview ? 'Back to editing' : 'Back to source'}
          onClick={back}
        >
          <ArrowLeft size={16} />
        </button>
        <strong>{preview ? (dirty ? 'Review edit' : 'Review request') : 'Edit lines'}</strong>
        <span>{start === end ? 'Line ' + start : 'Lines ' + start + '–' + end}</span>
        {preview ? (
          <>
            {dirty && (
              <span className="files-edit-counts">
                <b>+{rows.filter((row) => row.sign === '+').length}</b>
                <b>−{rows.filter((row) => row.sign === '-').length}</b>
              </span>
            )}
            <button
              className="icon-btn"
              aria-label="Show whitespace"
              title="Show whitespace"
              aria-pressed={whitespace}
              onClick={() => mark(!whitespace)}
            >
              <Pilcrow size={15} />
            </button>
          </>
        ) : (
          <>
            <button
              className="btn"
              title="Tab width"
              aria-label={'Tab width ' + tab}
              onClick={() => setTab(tab === 2 ? 4 : 2)}
            >
              Tab {tab}
            </button>
            <button
              className="icon-btn"
              aria-label="Discard edit"
              title="Discard edit"
              onClick={() => confirm(true)}
            >
              <Trash2 size={15} />
            </button>
          </>
        )}
      </div>
      {discard && (
        <div className="files-edit-discard" role="alert">
          Discard this edit?
          <button className="btn" autoFocus onClick={() => confirm(false)}>
            Keep
          </button>
          <button className="btn" onClick={() => close(true)}>
            Discard
          </button>
        </div>
      )}
      <div className="files-edit-body" inert={discard} style={{ tabSize: tab }}>
        <div className="files-edit-buffer" hidden={preview}>
          <div ref={numbers} aria-hidden="true">
            {Array.from({ length: count }, (_, i) => start + i).join('\n')}
          </div>
          <textarea
            aria-label="Replacement lines"
            ref={input}
            value={text}
            disabled={remove}
            onChange={(e) => change({ ...edit, text: e.target.value })}
            onScroll={(e) => {
              if (numbers.current) numbers.current.scrollTop = e.currentTarget.scrollTop
            }}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
          />
        </div>
        {preview && (
          <div
            className="files-edit-diff"
            ref={diff}
            role="region"
            aria-label={dirty ? 'Edit diff' : 'Selected lines'}
            tabIndex={0}
          >
            <div>
              {rows.map(({ sign, before, after, code, eof }, i) => (
                <div key={i} data-sign={sign}>
                  <span>{before}</span>
                  <span>{after}</span>
                  <b>{sign}</b>
                  <code>
                    {whitespace ? code.replaceAll(' ', '·').replaceAll('\t', '→\t') + (eof ? '' : '¶') : code}
                  </code>
                  {eof && <small>No final newline</small>}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="files-edit-info">
          {!preview && tools.goal && <p>Copied goal · {tools.goal}</p>}
          {preview ? (
            <>
              <strong>{task.title}</strong>
              {task.context && <p>{task.context}</p>}
              <p>{task.expected}</p>
              {dirty && (
                <small>
                  {patch
                    ? 'Only the patch includes up to 3 surrounding lines on each side.'
                    : 'Patch unavailable for this file encoding or line ending.'}
                </small>
              )}
            </>
          ) : (
            <>
              <div className="files-edit-options">
                <label>
                  <input
                    type="checkbox"
                    ref={deletion}
                    checked={remove}
                    onChange={(e) => change({ ...edit, remove: e.target.checked })}
                  />
                  Delete lines
                </label>
                {dirty ? (
                  <select
                    aria-label="Agent request"
                    value={apply ? 'apply' : 'review'}
                    onChange={(e) => change({ ...edit, apply: e.target.value === 'apply' })}
                  >
                    <option value="review">Review my edit</option>
                    <option value="apply">Apply my edit</option>
                  </select>
                ) : (
                  <span>Ask for suggestions</span>
                )}
              </div>
              <textarea
                aria-label="Instructions for agent"
                placeholder={
                  dirty
                    ? 'Add a note for the agent (optional)'
                    : 'What should the agent improve? Or edit the code above.'
                }
                rows={2}
                value={note}
                onChange={(e) => change({ ...edit, note: e.target.value })}
              />
            </>
          )}
          {(warning || error || tools.unavailable) && (
            <span className="files-limit" role="alert">
              {warning || error || 'This checkout or agent is unavailable.'}
            </span>
          )}
        </div>
      </div>
      <div className="files-edit-foot" inert={discard}>
        <small role="status">
          {action
            ? 'Checking source…'
            : preview
              ? 'No file writes. Confirm tasks separately.'
              : 'Draft in this tab only'}
        </small>
        {preview ? (
          <>
            {patch && (
              <button
                className="btn"
                disabled={!!action || tools.unavailable}
                onClick={() => check('download')}
              >
                <Download size={14} /> Download patch
              </button>
            )}
            <button
              className="btn primary"
              disabled={!!action || tools.unavailable}
              onClick={() => check('draft')}
            >
              <PencilLine size={14} /> Draft task
            </button>
          </>
        ) : (
          <button
            className="btn primary"
            disabled={!!warning || tools.unavailable}
            title={'Preview (' + displayKey('mod+enter') + ')'}
            onClick={() => show(true)}
          >
            {dirty ? <FileDiff size={14} /> : <ArrowRight size={14} />}{' '}
            {dirty ? 'Preview edit' : 'Preview request'}
          </button>
        )}
      </div>
    </section>
  )
}
