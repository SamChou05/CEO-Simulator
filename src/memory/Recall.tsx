import { BookOpen, X } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { blockedPaneText } from '../../server/pane-sharing.mjs'
import { deskRequest } from '../desks/data'
import { deskNames } from '../desks/types'
import type { Item } from './model'
import './recall.css'

type Props = {
  space: string
  query: string
  selected: Item[]
  onChange: (items: Item[]) => void
  disabled?: boolean
}
type Lookup = { items?: Item[]; error?: string; hint?: string }
const labels = { fact: 'Fact', event: 'Event', preference: 'Preference', procedure: 'Procedure' }
const identifier = (id: string) => typeof id === 'string' && /^[a-zA-Z0-9][\w.:-]{0,127}$/.test(id)
const revision = (n: number) => Number.isSafeInteger(n) && n > 0

// Shared copies are projected into the requesting workspace. The parent
// workspace, its private sources and unrecognized fields must stay out of UI
// and out of the selection passed to the composer.
function verified(items: Item[], space: string) {
  const ids = new Set<string>()
  let size = 0
  if (!Array.isArray(items) || items.length > 5) return false
  return items.every((item) => {
    if (
      !item ||
      Object.keys(item).length !== 8 ||
      !identifier(item.id) ||
      ids.has(item.id) ||
      item.space !== space ||
      !Object.hasOwn(labels, item.kind) ||
      !revision(item.revision) ||
      !Number.isSafeInteger(item.updatedAt) ||
      typeof item.text !== 'string' ||
      !item.text.trim() ||
      item.text.length > 1000 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Bidi_Control}\p{Cs}]/u.test(item.text) ||
      !Array.isArray(item.sources)
    )
      return false
    ids.add(item.id)
    size += item.text.length
    if (size > 4096) return false
    if (item.scope === 'personal')
      return (
        (item.kind === 'preference' || item.kind === 'procedure') &&
        !item.sources.length &&
        item.text.length <= 300
      )
    return (
      item.scope === 'workspace' &&
      item.sources.length > 0 &&
      item.sources.length <= 8 &&
      item.sources.every(
        (source) =>
          source &&
          Object.keys(source).length === 4 &&
          source.space === space &&
          typeof source.kind === 'string' &&
          /^[a-zA-Z][\w-]{0,47}$/.test(source.kind) &&
          identifier(source.id) &&
          revision(source.revision),
      )
    )
  })
}

function same(a: Item, b: Item) {
  return (
    a.id === b.id &&
    a.space === b.space &&
    a.revision === b.revision &&
    a.scope === b.scope &&
    a.kind === b.kind &&
    a.text === b.text &&
    a.updatedAt === b.updatedAt &&
    JSON.stringify(a.sources) === JSON.stringify(b.sources)
  )
}

async function lookupMemory(space: string, query: string, signal: AbortSignal): Promise<Item[]> {
  const { result } = await deskRequest('/memory', { space, action: 'recall', query: query.trim() }, signal)
  if (!verified(result?.items, space)) throw Error('Couldn’t verify these memories for this workspace.')
  return result.items.filter((item: Item) => item.kind !== 'event' && !blockedPaneText(item.text))
}

export async function currentMemories(space: string, query: string, selected: Item[], signal: AbortSignal) {
  const matches = await lookupMemory(space, query, signal)
  return selected.every((item) => matches.some((match) => same(item, match)))
}

const words = new Intl.Segmenter('en', { granularity: 'word' })
function terms(text: string) {
  return Array.from(words.segment(text.normalize('NFKC')))
    .filter((token) => token.isWordLike)
    .map((token) => token.segment.toLowerCase().replace(/['’]s$/u, ''))
}

function reason(text: string, query: Set<string>) {
  // Describe only visible overlap, without displaying other query terms or
  // implying a confidence score or permission to perform the remembered step.
  const overlap = [...new Set(terms(text))]
    .filter((word) => query.has(word))
    .sort((a, b) => b.length - a.length)
    .slice(0, 3)
  return overlap.length
    ? 'Your message also mentions ' + overlap.map((word) => '“' + word + '”').join(', ') + '.'
    : 'Found by a local text search of your message.'
}

function Preview({
  item,
  index,
  query,
  checked,
  disabled,
  toggle,
}: {
  item: Item
  index: number
  query: Set<string>
  checked: boolean
  disabled: boolean
  toggle: () => void
}) {
  const id = useId()
  const shared = item.scope === 'personal'
  return (
    <article className="memory-recall-item">
      <label>
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          aria-label={`Include ${item.kind} ${index + 1}`}
          aria-describedby={id + '-text ' + id + '-details'}
          onChange={toggle}
        />
        <strong>{labels[item.kind]}</strong>
        <span>{shared ? 'Shared personal copy' : 'This workspace'}</span>
      </label>
      <p className="memory-recall-text" id={id + '-text'} dir="auto">
        {item.text}
      </p>
      <div id={id + '-details'}>
        <p>{reason(item.text, query)}</p>
        <p>
          Memory revision {item.revision}
          {shared && ' · Original source details stay private.'}
        </p>
        {item.sources.map((source, index) => (
          <p key={index}>
            Source · {deskNames[source.space as keyof typeof deskNames] ?? source.space} · {source.kind} ·{' '}
            <bdi>{source.id}</bdi> · Revision {source.revision}
          </p>
        ))}
      </div>
    </article>
  )
}

function Picker({
  query,
  selected,
  onChange,
  lookup,
  close,
  retry,
}: Props & { lookup: Lookup; close: () => void; retry: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [])
  const { items, error, hint } = lookup
  const available = selected.filter((item) => items?.some((match) => same(item, match)))
  const unavailable = selected.length - available.length
  const tokens = new Set(items?.length ? terms(query) : [])
  const loading = !items && !error && !hint
  return createPortal(
    <dialog
      ref={dialog}
      className="memory-recall"
      aria-label="Use memory"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <header>
        <h2>Use memory</h2>
        <button type="button" className="icon-btn" aria-label="Close memory lookup" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="memory-recall-body">
        <p>
          Lookup stays on this device. When you send your message, only checked memories are included.
          Memories never authorize actions.
        </p>
        {loading && <p role="status">Looking for matches…</p>}
        {hint && <p role="status">{hint}</p>}
        {error && (
          <div role="alert">
            {error}{' '}
            <button className="btn" type="button" onClick={retry}>
              Try again
            </button>
          </div>
        )}
        {items?.length === 0 && (
          <p role="status">
            No matching memories available. Try different wording or check your memory settings.
          </p>
        )}
        {!loading && unavailable > 0 && (
          <div role="alert">
            Some selections couldn’t be verified for this message. Remove them before choosing new memories.
            <button className="btn" type="button" onClick={() => onChange(available)}>
              Remove unavailable
            </button>
          </div>
        )}
        {items?.map((item, index) => {
          const checked = available.some((current) => current.id === item.id)
          return (
            <Preview
              key={item.id}
              item={item}
              index={index}
              query={tokens}
              checked={checked}
              disabled={!!unavailable && !checked}
              toggle={() =>
                onChange(checked ? selected.filter((current) => current.id !== item.id) : [...selected, item])
              }
            />
          )
        })}
      </div>
      <footer>
        <span role="status">{selected.length} selected</span>
        <button type="button" className="btn primary" onClick={close}>
          Done
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}

export default function Recall(props: Props) {
  const { space, query, selected, onChange } = props
  const disabled = props.disabled || blockedPaneText(query)
  const [lookup, setLookup] = useState<Lookup>()
  const request = useRef<AbortController | null>(null)
  const count = useId()
  useLayoutEffect(() => {
    setLookup(undefined)
    return () => request.current?.abort()
  }, [space, query, disabled])

  function close() {
    request.current?.abort()
    const matches = lookup?.items
    if (matches) onChange(selected.filter((item) => matches.some((match) => same(item, match))))
    else if (lookup?.error) onChange([])
    setLookup(undefined)
  }

  async function search() {
    request.current?.abort()
    if (disabled) return
    if (!query.trim()) return setLookup({ hint: 'Write a message first, then look for matching memories.' })
    if (query.length > 4000)
      return setLookup({ hint: 'Shorten your message to 4,000 characters to look up memories.' })
    const controller = new AbortController()
    request.current = controller
    setLookup({})
    try {
      const items = await lookupMemory(space, query, controller.signal)
      if (!controller.signal.aborted) setLookup({ items })
    } catch {
      if (!controller.signal.aborted) setLookup({ error: 'Couldn’t reach local memory.' })
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn memory-recall-trigger"
        aria-label="Use memory"
        aria-haspopup="dialog"
        aria-describedby={selected.length ? count : undefined}
        disabled={disabled}
        onClick={() => void search()}
      >
        <BookOpen size={14} aria-hidden="true" />
        Use memory
        {!!selected.length && <span id={count}>{selected.length} selected</span>}
      </button>
      {!!selected.length && (
        <button
          type="button"
          className="icon-btn"
          aria-label="Remove selected memories"
          title="Remove selected memories"
          disabled={disabled}
          onClick={() => onChange([])}
        >
          <X size={14} />
        </button>
      )}
      {lookup && !disabled && <Picker {...props} lookup={lookup} close={close} retry={() => void search()} />}
    </>
  )
}
