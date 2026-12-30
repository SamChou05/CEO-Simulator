import { useRef, useState } from 'react'
import { Check, Copy, FileText, TextQuote, X } from 'lucide-react'
import './working-draft.css'

type Props = {
  text: string
  turn: number
  saved: boolean
  saving: boolean
  temporary: boolean
  blocked: boolean
  readOnly: boolean
  remaining: number
  edit: (text: string) => void
  quote: (text: string) => void
  close: () => void
}

export function WorkingDraft({
  text,
  turn,
  saved,
  saving,
  temporary,
  blocked,
  readOnly,
  remaining,
  edit,
  quote,
  close,
}: Props) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [copied, mark] = useState<string>()
  const [error, fail] = useState('')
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
  function add() {
    const el = field.current!
    const excerpt = text.slice(el.selectionStart, el.selectionEnd) || text
    if (excerpt.length > remaining) {
      fail(
        remaining > 0
          ? 'Select a shorter passage. Your message has room for ' + remaining + ' more characters.'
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
        <h2>Working draft</h2>
        <span>Reply {turn + 1}</span>
        <button aria-label="Close draft" title="Close draft" onClick={close}>
          <X size={16} />
        </button>
      </header>
      <div className="working-tools">
        <button onClick={copy} disabled={!text}>
          {copied === text ? <Check size={15} /> : <Copy size={15} />}{' '}
          {copied === text ? 'Copied' : 'Copy draft'}
        </button>
        <button
          onClick={add}
          disabled={!text.trim() || blocked}
          title="Add the selection or the whole draft without sending it"
        >
          <TextQuote size={15} />
          Add to message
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
          : 'Edits stay local. Add a passage to your message to share it with Relay.'}
      </p>
    </section>
  )
}
