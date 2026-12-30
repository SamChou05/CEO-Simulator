import { useMemo, useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { passageContext } from '../quoteExcerpt'
import type { Message } from './model'

// Keep transcript positions local. A response can only refer to the completed
// exchanges included in its request, even if an older message uses the same words.
export function sharedMessages(messages: Message[]) {
  const recent: (Message & { index: number })[] = []
  for (let i = messages.length - 1; i > 0 && recent.length < 20; i--) {
    const user = messages[i - 1]
    const reply = messages[i]
    if (user.role === 'user' && reply.role === 'assistant' && user.text.trim() && reply.text.trim())
      recent.unshift({ ...user, index: i - 1 }, { ...reply, index: i })
  }
  return recent
}

export type Passage = { text: string; start: number; end: number; message?: number }
type Props = {
  source: { text?: string; messages?: Message[] }
  title: string
  quote: string
  disabled: boolean
  open: (passage: Passage) => void
}

const pageSize = 4

// The provider supplies a verbatim quote but no occurrence number. When
// several passages match, let the reader choose using the surrounding words.
function findMatches(source: Props['source'], quote: string, offset: number) {
  const shown: Passage[] = []
  let total = 0
  function find(text: string, message?: number) {
    for (let start = text.indexOf(quote); start >= 0; start = text.indexOf(quote, start + 1)) {
      if (total >= offset && shown.length < pageSize)
        shown.push({ text, message, start, end: start + quote.length })
      total++
    }
  }
  if (!quote) return { shown, total }
  if (source.text) find(source.text)
  source.messages?.forEach(({ text }, index) => find(text, index))
  return { shown, total }
}

export function CitationLinks({ source, title, quote, disabled, open }: Props) {
  const [offset, setOffset] = useState(0)
  const { shown, total } = useMemo(() => findMatches(source, quote, offset), [source, quote, offset])
  return (
    <>
      {total > 1 && <small>{total} matching passages. Choose one to open.</small>}
      {shown.map((passage, i) => {
        const { text, start, end, message } = passage
        const { before, after } = passageContext(text, start, end)
        const role = message === undefined ? '' : source.messages?.[message].role === 'user' ? 'You' : 'Relay'
        return (
          <button key={offset + i} type="button" disabled={disabled} onClick={() => open(passage)}>
            {title} <ArrowUpRight size={13} aria-hidden="true" />
            {(role || total > 1) && (
              <small>
                {[role, total > 1 ? 'Match ' + (offset + i + 1) + ' of ' + total : '']
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            )}
            <q>
              {before}
              <mark>{quote}</mark>
              {after}
            </q>
          </button>
        )
      })}
      {total > pageSize && (
        <div className="pr-pages">
          <button type="button" disabled={disabled || !offset} onClick={() => setOffset(offset - pageSize)}>
            Previous matches
          </button>
          <button
            type="button"
            disabled={disabled || offset + pageSize >= total}
            onClick={() => setOffset(offset + pageSize)}
          >
            Next matches
          </button>
        </div>
      )}
    </>
  )
}
