import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { passageContext } from '../quoteExcerpt'
import { revealDocument } from '../panes/revealDocument'
import type { Citation, Fields, Item } from './model'
import { quoteMatches } from './quoteContext'

type Props = { item: Item; citation: Citation; values: Fields; labels: Fields }

export default function CitedPassage({ item, citation, values, labels }: Props) {
  const { quote } = citation
  const [index, select] = useState(0)
  const mark = useRef<HTMLElement>(null)
  const matches = useMemo(
    () => (item.id === citation.id && item.revision === citation.revision ? quoteMatches(item, quote) : []),
    [item, citation],
  )
  const match = matches[index]
  useLayoutEffect(() => {
    mark.current?.scrollIntoView({ block: 'nearest' })
  }, [index])
  if (!match) return <p role="status">This citation refers to an earlier version of the record.</p>
  const { field, start } = match
  const text = item[field]
  const end = start + quote.length
  const context = passageContext(text, start, end)
  const same = values[field] === text
  function jump() {
    const dialog = mark.current?.closest('dialog')
    const input = dialog?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      '[data-record-field="' + field + '"] :is(textarea,input)',
    )
    if (!input || !same || input.disabled) return
    if (input instanceof HTMLTextAreaElement) {
      // Textareas present CRLF as a single line break.
      const offset = (n: number) => text.slice(0, n).replace(/\r\n?/g, '\n').length
      revealDocument(input, offset(start), offset(end))
    } else {
      input.focus({ preventScroll: true })
      if (input.type !== 'date') input.setSelectionRange(start, end)
    }
    input.scrollIntoView({ block: 'center' })
  }
  return (
    <section className="lk-cited" aria-label="Cited passage">
      <div>
        <strong>Saved record · {labels[field]}</strong>
        {matches.length > 1 && (
          <>
            <button
              className="icon-btn"
              onClick={() => select((index + matches.length - 1) % matches.length)}
              aria-label="Previous match"
            >
              <ChevronLeft size={14} />
            </button>
            <span aria-live="polite">
              {index + 1} of {matches.length}
            </span>
            <button
              className="icon-btn"
              onClick={() => select((index + 1) % matches.length)}
              aria-label="Next match"
            >
              <ChevronRight size={14} />
            </button>
          </>
        )}
        {same && (
          <button className="link" type="button" onClick={jump}>
            Go to field
          </button>
        )}
      </div>
      <blockquote dir="auto">
        {context.before}
        <mark ref={mark}>{quote}</mark>
        {context.after}
      </blockquote>
      {!same && <small>Your draft differs from this saved passage.</small>}
    </section>
  )
}
