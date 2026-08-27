import { useImperativeHandle, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { CornerDownLeft } from 'lucide-react'
import type { FileLocation, Lookup } from './location'
import { resolveLocation } from './location'

export type LocationAction = { activate: () => void; focus: () => void }

type Props = {
  input: string
  candidates: FileLocation[]
  lookup: Lookup
  open: (path: string, location?: FileLocation) => void
  action: RefObject<LocationAction | null>
  exact: boolean
}

function label({ start, end, column }: FileLocation) {
  if (column) return 'Line ' + start + ', column ' + column
  return start === end ? 'Line ' + start : 'Lines ' + start + '–' + end
}

// Keyed by the literal filter and current selection. Switching either, leaving
// the Files tab, or refreshing the checkout cancels an outstanding lookup.
export default function LocationChoice({ input, candidates, lookup, open, action, exact }: Props) {
  const [pending, setPending] = useState(false)
  const [choices, setChoices] = useState<FileLocation[]>([])
  const [error, setError] = useState('')
  const live = useRef(false)
  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const first = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (choices.length) first.current?.focus()
  }, [choices])
  useImperativeHandle(action, () => ({
    focus: () => first.current?.focus(),
    activate: () => {
      if (choices.length) first.current?.focus()
      else void check()
    },
  }))

  async function check(choice?: FileLocation) {
    if (pending) return
    const opener = document.activeElement
    setPending(true)
    setError('')
    try {
      const result = await resolveLocation(input, candidates, lookup, choice)
      if (!live.current || document.hidden || document.activeElement !== opener) return
      if ('options' in result) setChoices(result.options)
      else open(result.path, result.location)
    } catch (reason) {
      if (live.current) {
        setChoices([])
        setError(reason instanceof Error ? reason.message : 'Could not check this file location.')
      }
    } finally {
      if (live.current) setPending(false)
    }
  }

  // The debounced filter can finish during an explicit lookup. Keep that
  // request alive so Enter still opens the exact literal file.
  if (exact && !pending) return null
  const ambiguous = !choices.length && candidates.length > 1
  return (
    <div className="files-location">
      {choices.length > 0 && <span role="status">Choose the file and line to open.</span>}
      {(choices.length ? choices : [candidates[0]]).map((item, index) => (
        <button
          key={item.path}
          ref={index === 0 ? first : undefined}
          type="button"
          aria-label={choices.length ? undefined : 'Open location'}
          aria-description={choices.length ? undefined : input}
          aria-disabled={pending}
          title={ambiguous ? input : item.path + ' · ' + label(item)}
          onClick={() => check(choices.length ? item : undefined)}
          onKeyDown={(e) => {
            if (e.repeat && e.key === 'Enter') e.preventDefault()
          }}
        >
          <bdi>{ambiguous ? input : item.path}</bdi>
          <span>
            {ambiguous ? 'Open location' : label(item)} {!choices.length && <CornerDownLeft size={13} />}
          </span>
        </button>
      ))}
      {pending && <span role="status">Checking exact paths…</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
