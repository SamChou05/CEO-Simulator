import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, History, RotateCcw, WandSparkles } from 'lucide-react'
import { deskRequest } from '../desks/data'
import type { useDesignAccount } from '../design/DesignAccount'
import type { DraftVersion } from './chatStore'
import { revisionDiff } from './revisionDiff'
import './draft-revision.css'

export type Review = {
  text: string
  fileName?: string
  original: string
  versions: DraftVersion[]
  edit: (text: string, reason?: DraftVersion['reason']) => boolean
  passage?: { start: number; end: number; selected: boolean }
}
type Props = { review: Review; selection: ReturnType<typeof useDesignAccount>; close: () => void }
const labels = { manual: 'Saved version', restore: 'Before restore', revision: 'Before revision' }

function readable(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' && value.length <= limit && !!value.trim() && !/[\0\uD800-\uDFFF]/u.test(value)
  )
}

function Suggestion({ before, after }: { before: string; after: string }) {
  const [preview, set] = useState(false)
  const changes = useMemo(() => revisionDiff(before, after), [before, after])
  return (
    <>
      <div className="revision-controls">
        <button aria-pressed={!preview} onClick={() => set(false)}>
          Changes
        </button>
        <button aria-pressed={preview} onClick={() => set(true)}>
          Preview
        </button>
      </div>
      {preview ? (
        <pre tabIndex={0}>{after}</pre>
      ) : (
        <div className="revision-comparison">
          <span>Current</span>
          <pre tabIndex={0}>
            {changes.map(({ kind, text }, i) =>
              kind === 'remove' ? <del key={i}>{text}</del> : kind === 'same' ? text : null,
            )}
          </pre>
          <span>Suggested</span>
          <pre tabIndex={0}>
            {changes.map(({ kind, text }, i) =>
              kind === 'add' ? <ins key={i}>{text}</ins> : kind === 'same' ? text : null,
            )}
          </pre>
        </div>
      )}
    </>
  )
}

export function DraftRevision({ review, selection, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const job = useRef<AbortController | null>(null)
  const [prompt, type] = useState('')
  const [waiting, wait] = useState(false)
  const [error, fail] = useState('')
  const [result, suggest] = useState('')
  const [index, choose] = useState(0)
  const { text, passage, versions, original, edit } = review
  const title = passage ? 'Revise draft' : 'Draft history'
  const before = passage ? text.slice(passage.start, passage.end) : ''
  const version = versions[index]?.text ?? original
  const problem = selection.problem
    ? 'Codex (' +
      selection.label +
      ') · ' +
      selection.problem +
      '. Check your chat account before requesting changes.'
    : prompt.length > 2000
      ? 'Use up to 2,000 characters for your instructions.'
      : !readable(before, 24000) || (prompt.trim() && !readable(prompt, 2000))
        ? 'Check for invalid characters in the passage or instructions.'
        : ''
  const valid = !!prompt.trim() && !problem
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    input.current?.focus()
    return () => {
      job.current?.abort()
      el.close()
    }
  }, [])
  async function request() {
    if (job.current || !valid || result) return
    const controller = new AbortController()
    job.current = controller
    wait(true)
    fail('')
    try {
      const response = await deskRequest(
        '/routine-assist',
        { mode: 'rewrite', text: before, prompt, account: selection.account },
        controller.signal,
      )
      if (controller.signal.aborted) return
      const next = response?.result?.text
      if (!readable(next, 32000) || Object.keys(response.result).length !== 1)
        throw Error('Relay returned an invalid suggestion. Try again.')
      if (next === before) throw Error('Relay suggested no changes. Try a different instruction.')
      if (text.length - before.length + next.length > 100000)
        throw Error('This revision would exceed 100,000 characters. Ask for a shorter version.')
      suggest(next)
    } catch (e) {
      if (!controller.signal.aborted) fail(e instanceof Error ? e.message : 'Could not reach Relay.')
    } finally {
      job.current = null
      if (!controller.signal.aborted) wait(false)
    }
  }
  function commit(next: string, reason: DraftVersion['reason']) {
    if (edit(next, reason)) close()
    else fail('This draft has changed. Close this window and review the latest text.')
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="draft-review"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        {passage ? <WandSparkles size={18} /> : <History size={18} />}
        <h2>{title}</h2>
        {passage && <span>{passage.selected ? 'Selected text' : 'Full draft'}</span>}
      </header>
      {passage ? (
        result ? (
          <>
            <Suggestion before={before} after={result} />
            <p role="status">
              You can restore the current draft from Draft history after applying this revision.
            </p>
          </>
        ) : (
          <>
            <pre tabIndex={0}>{before}</pre>
            <textarea
              ref={input}
              aria-label="Revision instructions"
              placeholder="What should change?"
              rows={3}
              value={prompt}
              readOnly={waiting}
              onChange={(e) => {
                type(e.target.value)
                fail('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void request()
                }
              }}
            />
            <div className="revision-controls">
              {['Make it shorter', 'Use plain language', 'Fix grammar'].map((instruction) => (
                <button
                  key={instruction}
                  disabled={waiting}
                  onClick={() => {
                    type(prompt.trim() ? prompt.trimEnd() + '\n' + instruction : instruction)
                    fail('')
                    input.current?.focus()
                  }}
                >
                  {instruction}
                </button>
              ))}
            </div>
            <p role="status">
              {waiting
                ? 'Preparing a suggestion…'
                : problem || <>Only the text above and your instructions go to Codex ({selection.label}).</>}
            </p>
          </>
        )
      ) : (
        <>
          <select aria-label="Draft version" value={index} onChange={(e) => choose(Number(e.target.value))}>
            {versions.map(({ updated, reason }, i) => (
              <option key={i} value={i}>
                {labels[reason]} · {new Date(updated).toLocaleString()}
              </option>
            ))}
            <option value={versions.length}>{review.fileName ? 'Original draft' : 'Original answer'}</option>
          </select>
          <pre tabIndex={0}>{version || <span>Empty draft</span>}</pre>
          <p>
            {text.length > 100000
              ? 'Shorten this draft to 100,000 characters before saving or restoring.'
              : 'This chat keeps the last 10 versions and the original text. Restoring saves your current draft first.'}
          </p>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button className="btn" onClick={close}>
          Cancel
        </button>
        {!passage ? (
          <>
            <button
              className="btn"
              title="Save the current working draft in history"
              onClick={() => commit(text, 'manual')}
              disabled={versions[0]?.text === text || text.length > 100000}
            >
              Save version
            </button>
            <button
              className="btn primary"
              disabled={version === text || text.length > 100000}
              onClick={() => commit(version, 'restore')}
            >
              <RotateCcw size={14} /> Restore version
            </button>
          </>
        ) : result ? (
          <>
            <button
              className="btn"
              onClick={() => {
                suggest('')
                fail('')
                requestAnimationFrame(() => input.current?.focus())
              }}
            >
              Edit instructions
            </button>
            <button
              className="btn primary"
              onClick={() =>
                commit(text.slice(0, passage.start) + result + text.slice(passage.end), 'revision')
              }
            >
              <Check size={15} /> Apply revision
            </button>
          </>
        ) : (
          <button
            className="btn primary"
            disabled={waiting || !valid}
            onClick={request}
            title="Suggest changes (⌘Enter or Ctrl+Enter)"
          >
            Suggest changes
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}
