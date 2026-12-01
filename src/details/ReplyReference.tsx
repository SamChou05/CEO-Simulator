import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { taskEvidence } from '../../server/evidence.mjs'
import { replyDigest } from '../digest'
import type { Panel } from '../types'
import { usePanel } from './context'

type Span = { start: number; end: number }
type Capture = {
  project: string
  worker: string
  item: string
  text: string
  span?: Span
  reason?: string
  review?: Panel['replyReview']
  whole?: boolean
}

// A Markdown selection need not be a contiguous slice of the original. Only
// accept an exact, unambiguous selection inside one plain paragraph.
function selectedSpan(button: HTMLElement, text: string, selection: Selection | null): Span | undefined {
  if (!selection || selection.isCollapsed) return { start: 0, end: text.length }
  if (selection.rangeCount !== 1) return
  const body = button.closest('.rd-chat')?.querySelector(':scope > .rd-md')
  const range = selection.getRangeAt(0)
  const node = range.startContainer
  const paragraph = node.parentElement
  if (
    !body ||
    node !== range.endContainer ||
    node.nodeType !== Node.TEXT_NODE ||
    paragraph?.tagName !== 'P' ||
    paragraph.parentElement !== body ||
    paragraph.childElementCount
  )
    return
  const slice = range.toString()
  const start = text.indexOf(slice)
  if (!slice.trim() || start < 0 || start !== text.lastIndexOf(slice)) return
  // A Markdown entity may look identical to text hidden in a link target.
  // Match the containing paragraph at the same offset, on a line of its own.
  const plain = node.textContent || ''
  const offset = start - range.startOffset
  if (
    offset < 0 ||
    !text.startsWith(plain, offset) ||
    !/(?:^|[\r\n]) {0,3}$/.test(text.slice(0, offset)) ||
    !/^[ \t]*(?:[\r\n]|$)/.test(text.slice(offset + plain.length))
  )
    return
  const rendered = body.textContent || ''
  if (rendered.indexOf(slice) !== rendered.lastIndexOf(slice)) return
  return { start, end: start + slice.length }
}

// Textareas expose LF line endings even when the original has CRLF. Count
// UTF-16 positions in the display and the original without normalizing the copy.
export function originalOffset(text: string, position: number) {
  let offset = 0
  for (let i = 0; i < position; i++) {
    if (text[offset] === '\r' && text[offset + 1] === '\n') offset++
    offset++
  }
  return offset
}

function splitsPair(text: string, i: number) {
  return /[\uD800-\uDBFF]/.test(text.charAt(i - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(i))
}

// One in-flight choice per thread. Unrelated project snapshots leave it alone.
export function useReplyReference(
  worker: string,
  replies: Map<string, string>,
  visible: boolean,
  sender?: string,
) {
  const { p, open, foreground } = usePanel()
  const [capture, setCapture] = useState<Capture>()
  const [attempts] = useState(() => new Map<string, string>())
  const field = useRef<HTMLTextAreaElement>(null)
  const source = (id: string) => p.workers.find((w) => w.id === worker)?.chat.find((row) => row.id === id)
  const current =
    capture &&
    visible &&
    foreground !== false &&
    p.id === capture.project &&
    worker === capture.worker &&
    (!capture.review ||
      (capture.review.sender === sender && source(capture.item)?.at === capture.review.at)) &&
    replies.get(capture.item) === capture.text

  function begin(item: string, button: HTMLElement, share = false) {
    const text = replies.get(item)
    if (!text || !visible || foreground === false) return
    const at = share ? source(item)?.at : undefined
    const review =
      share && sender && at !== undefined && Number.isSafeInteger(at) ? { sender, at, attempts } : undefined
    if (share && !review) return
    // Without a selection, sharing the entire reply requires a separate
    // choice. Ambiguous selections only allow a fresh, exact selection.
    const selection = window.getSelection()
    const whole = share && selection?.isCollapsed === true
    const span = share && (!selection || whole) ? undefined : selectedSpan(button, text, selection)
    setCapture({
      project: p.id,
      worker,
      item,
      text,
      span,
      review,
      whole,
      reason: span
        ? undefined
        : whole
          ? 'Select text below or use the whole reply. You’ll choose who gets it before sending.'
          : 'The selection could not be matched uniquely. Select the exact text to attach below.',
    })
  }

  const finish = useEffectEvent((digest: string) => {
    if (!current || !capture?.span) return
    const { project, worker, item, text, span } = capture
    // The message transport trims outer whitespace. Adjust the source offsets
    // before review so the displayed text and stored message agree exactly.
    const selected = text.slice(span.start, span.end)
    const contextDraft = capture.review ? selected.trim() : selected
    const start = span.start + (capture.review ? selected.length - selected.trimStart().length : 0)
    const replySource = { project, worker, item, start, end: start + contextDraft.length, digest }
    try {
      // Apply the same escaped JSON byte limit as the final task submission.
      taskEvidence({ kind: 'reply', text: contextDraft, edited: false, source: replySource })
    } catch (error) {
      setCapture({
        ...capture,
        span: undefined,
        reason: capture.review
          ? 'Could not verify this excerpt. Choose a shorter passage or reopen the chat.'
          : error instanceof Error
            ? error.message
            : 'Select a shorter passage.',
      })
      return
    }
    setCapture(undefined)
    if (capture.review) {
      open({ kind: 'message', worker, contextDraft, replySource, replyReview: capture.review })
      return
    }
    open({ kind: 'task', worker, evidenceKind: 'reply', contextDraft, replySource })
  })

  useLayoutEffect(() => {
    if (!capture) return
    if (!current) return setCapture(undefined)
    const { text, span } = capture
    if (!span) {
      field.current?.focus()
      field.current?.parentElement?.scrollIntoView({ block: 'nearest' })
      return
    }
    if (
      splitsPair(text, span.start) ||
      splitsPair(text, span.end) ||
      !text.slice(span.start, span.end).trim()
    ) {
      setCapture({ ...capture, span: undefined, reason: 'Select nonblank text with complete characters.' })
      return
    }
    let active = true
    replyDigest(text).then(
      (digest) => {
        if (active) finish(digest)
      },
      () => {
        if (active)
          setCapture({
            ...capture,
            span: undefined,
            reason: 'Could not verify this reply. Use localhost or HTTPS and try again.',
          })
      },
    )
    return () => {
      active = false
    }
  }, [capture, current])

  function acceptSelection() {
    const input = field.current
    if (!capture || !input) return
    const start = originalOffset(capture.text, input.selectionStart)
    const end = originalOffset(capture.text, input.selectionEnd)
    setCapture({ ...capture, whole: false, span: { start, end } })
  }

  const cancel = () => setCapture(undefined)
  const picker = current && capture?.reason && (
    <div
      className="rd-box"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          cancel()
        }
      }}
    >
      <strong>Choose a reply excerpt</strong>
      <p className="rd-muted" role="status">
        {capture.reason}
      </p>
      <textarea
        ref={field}
        aria-label="Original reply"
        readOnly
        spellCheck={false}
        value={capture.text}
        rows={5}
      />
      <div className="rd-inline rd-wrap">
        <button type="button" className="rd-btn rd-mini" onClick={cancel}>
          Cancel
        </button>
        {capture.whole && (
          <button
            type="button"
            className="rd-btn rd-mini"
            onClick={() =>
              setCapture({ ...capture, whole: false, span: { start: 0, end: capture.text.length } })
            }
          >
            Use whole reply
          </button>
        )}
        <button
          type="button"
          className="rd-primary rd-mini"
          onMouseDown={(event) => event.preventDefault()}
          onClick={acceptSelection}
          disabled={!!capture.span}
        >
          Use selection
        </button>
      </div>
    </div>
  )
  return { begin, item: capture?.item, picker }
}
