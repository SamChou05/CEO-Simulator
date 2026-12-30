import { useDesignAccount, DesignAccount } from '../design/DesignAccount'
import { useDesign } from '../design/WorkspaceDesign'
import { useRef, useState, useEffect } from 'react'
import { ArrowUp, Sparkles, X } from 'lucide-react'
import { deskRequest, useSession } from './data'
import { deskNames, type DeskItem, type Space } from './types'
import type { CustomView } from './DeskViews'

type DraftResult = { title: string; body: string }
type Answer = { mode: 'draft'; source: string; value: DraftResult } | { mode: 'view'; value: CustomView }
type Props = {
  space: Space
  item?: DeskItem
  onDraft: (draft: DraftResult) => void
  build: (text: string) => boolean
  onView: (v: CustomView) => void
  disabled: boolean
}
export function DeskAssistant({ space, item, onDraft, onView, disabled, build }: Props) {
  const selection = useDesignAccount(space, useDesign()?.accounts)
  const ui = /^\s*\/ui(?:\s+|$)/i
  const [mode, choose] = useState<'draft' | 'view'>('draft')
  const [text, write] = useSession('relay:desk-prompt:' + space, '', (x) => typeof x === 'string')
  const [answer, show] = useState<Answer>()
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      controller.current?.abort()
    },
    [],
  )
  const context = item ? { title: item.title, body: item.body } : undefined
  const source = JSON.stringify([selection.account, item?.id, context])
  const draft = answer?.mode === 'draft' && answer.source === source ? answer.value : undefined
  const content = space === 'content'
  useEffect(() => {
    if (item) choose('draft')
  }, [item?.id])
  async function send() {
    if (disabled || (mode === 'view' && item) || !text.trim() || controller.current) return
    if (ui.test(text)) {
      if (!build(text.replace(ui, '')))
        return fail('A design is already being generated. Finish it before starting another.')
      fail('')
      write('')
      return
    }
    const job = new AbortController()
    controller.current = job
    wait(true)
    fail('')
    try {
      const payload =
        mode === 'view'
          ? { mode, space, prompt: text }
          : { mode, space, prompt: text, document: context, previous: draft?.body }
      const { result } = await deskRequest('/assist', { ...payload, account: selection.account }, job.signal)
      if (job.signal.aborted) return
      show(mode === 'view' ? { mode, value: result } : { mode, value: result, source })
      write('')
    } catch (e) {
      if (!job.signal.aborted) fail(e instanceof Error ? e.message : 'Request failed.')
    } finally {
      controller.current = null
      wait(false)
    }
  }
  return (
    <section className="desk-assist" aria-label={deskNames[space] + ' assistant'}>
      {answer && (
        <div className="desk-result">
          <div className="desk-line">
            <strong>{answer.value.title}</strong>
            <button className="icon-btn" aria-label="Dismiss answer" onClick={() => show(undefined)}>
              <X size={16} />
            </button>
          </div>
          {answer.mode === 'view' ? (
            <button
              className="btn"
              disabled={disabled || busy || !!item}
              onClick={() => {
                onView(answer.value)
                show(undefined)
              }}
            >
              Review view
            </button>
          ) : (
            <>
              <div className="desk-answer">{answer.value.body}</div>
              {draft ? (
                <button
                  disabled={disabled || busy}
                  className="btn"
                  onClick={() => {
                    onDraft(draft)
                    show(undefined)
                  }}
                >
                  {item
                    ? 'Use as ' + (content ? 'draft' : 'notes')
                    : 'Review new ' + (content ? 'post' : 'task')}
                </button>
              ) : (
                <span className="desk-help">The document changed. Copy the text you want to keep.</span>
              )}
            </>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      <form
        className="desk-compose"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <textarea
          aria-label={'Ask Codex in ' + deskNames[space]}
          rows={1}
          maxLength={4000}
          value={text}
          readOnly={busy}
          onChange={(e) => write(e.target.value)}
          placeholder={
            mode === 'view'
              ? content
                ? 'Design a calendar for newsletter drafts…'
                : 'Show blocked work as a board…'
              : 'Ask Codex in ' + deskNames[space] + '…'
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
        />
        <div className="desk-line">
          <Sparkles size={16} />
          <DesignAccount selection={selection} disabled={busy} />
          <select
            disabled={busy || disabled}
            aria-label="Codex mode"
            value={mode}
            onChange={(e) => choose(e.target.value as 'draft' | 'view')}
          >
            <option value="draft">Ask Codex</option>
            <option value="view" disabled={!!item}>
              Design a view
            </option>
          </select>
          <span className="desk-help" role="status">
            {ui.test(text)
              ? 'Open workspace builder'
              : busy
                ? 'Waiting for Codex…'
                : mode === 'view'
                  ? 'Prompt only'
                  : (item ? 'Prompt + open ' + (content ? 'draft' : 'task') : 'Prompt only') +
                    (draft ? ' + last reply' : '')}
          </span>
          {busy ? (
            <button type="button" className="btn" onClick={() => controller.current?.abort()}>
              Stop
            </button>
          ) : (
            <button
              type="submit"
              className="btn primary"
              disabled={!text.trim() || disabled || (mode === 'view' && !!item)}
              aria-label={ui.test(text) ? 'Open workspace builder' : 'Send to Codex'}
            >
              <ArrowUp size={17} />
            </button>
          )}
        </div>
      </form>
    </section>
  )
}
