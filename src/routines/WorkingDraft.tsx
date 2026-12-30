import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, Copy, Download, FileText, History, Paperclip, WandSparkles, TextQuote, X } from 'lucide-react'
import { SaveDraft } from './DraftFilesDialog'
import { DraftRevision, type Review } from './DraftRevision'
import type { useDesignAccount } from '../design/DesignAccount'
import type { ChatSource, DraftVersion, RevisionDraft } from './chatStore'
import './working-draft.css'

type Props = {
  text: string
  fileName?: string
  turn: number | 'file'
  saved: boolean
  saving: boolean
  temporary: boolean
  retry: () => void
  blocked: boolean
  readOnly: boolean
  remaining: number
  selection: ReturnType<typeof useDesignAccount>
  versions?: DraftVersion[]
  pending?: RevisionDraft
  original: string
  edit: Review['edit']
  attach: (source: ChatSource) => void
  quote: (text: string) => void
  close: () => void
}

export function WorkingDraft({
  text,
  turn,
  fileName,
  saved,
  saving,
  temporary,
  retry,
  blocked,
  readOnly,
  remaining,
  selection,
  versions,
  pending,
  original,
  edit,
  quote,
  attach,
  close,
}: Props) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [copied, mark] = useState<string>()
  const [error, fail] = useState('')
  const [review, open] = useState<Review>()
  const [exporting, showSave] = useState(false)
  const [status, report] = useState('')
  // Dialog dismissal can reset a textarea's selection. Restore it before
  // the next keystroke, without a delayed focus change after navigation.
  const resume = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    if (exporting || review) return
    const restore = resume.current
    resume.current = null
    restore?.()
  }, [exporting, review])
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        !e.defaultPrevented &&
        !e.isComposing &&
        !e.repeat &&
        !e.shiftKey &&
        !e.altKey &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 's' &&
        field.current?.getClientRects().length &&
        !document.querySelector('dialog[open]')
      ) {
        e.preventDefault()
        const origin = document.activeElement
        if (origin instanceof HTMLTextAreaElement) {
          const { selectionStart, selectionEnd, selectionDirection } = origin
          resume.current = () => {
            if (!origin.isConnected) return
            origin.focus()
            origin.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
          }
        }
        showSave(true)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  // Textarea offsets count a CRLF pair as one character. Map back to the
  // source before slicing so a selection never shares an adjacent character.
  function range() {
    const { selectionStart: start, selectionEnd: end } = field.current!
    if (start === end) return { start: 0, end: text.length, selected: false }
    let left = start,
      right = end
    for (let i = 0; i < right; i++) {
      if (text[i] === '\r' && text[i + 1] === '\n') {
        if (i < left) left++
        right++
        i++
      }
    }
    return { start: left, end: right, selected: true }
  }
  function show(history: boolean) {
    fail('')
    const passage = range()
    if (!history && !pending) {
      const excerpt = text.slice(passage.start, passage.end)
      if (!excerpt.trim()) return fail('Select a passage that contains text.')
      if (excerpt.length > 24000) return fail('Select up to 24,000 characters to revise at a time.')
    }
    const previous = history ? undefined : pending
    const target =
      previous && previous.start !== null
        ? { start: previous.start, end: previous.start + previous.source.length, selected: previous.selected }
        : passage
    open({
      text,
      edit,
      original,
      fileName,
      versions: versions ?? [],
      previous,
      passage: history ? undefined : target,
    })
  }
  const words = text.match(/\S+/g)?.length ?? 0
  async function copy() {
    fail('')
    try {
      await navigator.clipboard.writeText(text)
      mark(text)
    } catch {
      field.current?.select()
      fail('Press ⌘C to copy the selected text.')
    }
  }
  function discuss() {
    fail('')
    const { start, end, selected } = range()
    const excerpt = text.slice(start, end)
    // A unique passage can move when the introduction is edited. For a
    // repeated passage only the chosen occurrence can stand in for it.
    const repeated = selected && text.indexOf(excerpt) !== text.lastIndexOf(excerpt)
    attach({
      scope: selected ? 'selection' : 'draft',
      text: excerpt,
      origin: turn,
      ...(repeated && { offset: start }),
    })
  }
  function add() {
    const { start, end } = range()
    const excerpt = text.slice(start, end)
    if (excerpt.length > remaining) {
      fail(
        remaining > 0
          ? 'Select a shorter passage or use Attach to chat. Your message has room for ' +
              remaining +
              ' more characters.'
          : 'Make room in your message before adding a passage.',
      )
      return
    }
    fail('')
    quote(excerpt)
  }
  return (
    <section className="working-draft" aria-label="Working draft">
      <header>
        <FileText size={17} />
        <h2 title={fileName} dir="auto">
          {fileName ?? 'Working draft'}
        </h2>
        {typeof turn === 'number' && <span>Reply {turn + 1}</span>}
        <button
          aria-label="Save a copy"
          title="Save a copy (⌘S or Ctrl+S)"
          onClick={() => {
            resume.current = () => field.current?.focus()
            showSave(true)
          }}
        >
          <Download size={16} />
        </button>
        <button
          aria-label="Draft history"
          title="Draft history"
          onClick={() => show(true)}
          disabled={readOnly}
        >
          <History size={16} />
        </button>
        <button aria-label="Close draft" title="Close draft" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="working-tools">
        <button
          className="draft-revise"
          onClick={() => show(false)}
          title="Revise a selection or the whole draft"
          disabled={readOnly || (!pending && (!text.trim() || text.length > 100000))}
        >
          <WandSparkles size={15} /> {pending ? 'Resume revision' : 'Revise'}
        </button>
        <button
          onClick={discuss}
          aria-label="Attach to chat"
          title="Attach to chat for one message"
          disabled={!text.trim() || blocked}
        >
          <Paperclip size={15} /> Attach
        </button>
        <button
          aria-label="Quote"
          onClick={add}
          disabled={!text.trim() || blocked}
          title="Quote text directly in your message"
        >
          <TextQuote size={15} />
          Quote
        </button>
        <button
          aria-label={copied === text ? 'Copied' : 'Copy draft'}
          title="Copy draft"
          onClick={copy}
          disabled={!text}
        >
          {copied === text ? <Check size={15} /> : <Copy size={15} />} {copied === text ? 'Copied' : 'Copy'}
        </button>
      </div>
      <textarea
        ref={field}
        aria-label="Draft text"
        value={text}
        readOnly={readOnly}
        autoFocus
        onChange={(e) => {
          fail('')
          report('')
          edit(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            close()
          }
        }}
        placeholder="Write your own version…"
      />
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <span>
          {words.toLocaleString()} {words === 1 ? 'word' : 'words'}
        </span>
        <span>
          {temporary
            ? 'Only in this tab'
            : saving
              ? 'Saving…'
              : saved
                ? 'Saved in this chat'
                : 'Original answer'}
        </span>
      </footer>
      <p>
        {text.length > 100000
          ? 'Over the save limit. Copy the draft or shorten it to 100,000 characters.'
          : 'Select a passage to revise, attach or quote. With no selection, Relay uses the whole draft.'}
      </p>
      {exporting && (
        <SaveDraft
          text={text}
          source={fileName}
          close={(message) => {
            showSave(false)
            report(message ?? '')
          }}
        />
      )}
      {review && (
        <DraftRevision
          review={review}
          saving={saving}
          temporary={temporary}
          retry={retry}
          selection={selection}
          close={() => {
            report('')
            resume.current = () => field.current?.focus()
            open(undefined)
          }}
        />
      )}
    </section>
  )
}
