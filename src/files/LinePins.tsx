import { Bookmark, BookmarkCheck } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { lineFingerprint } from './lineFingerprint'
import type { Preview } from './excerpts'
import { pinLimit, relativeFile, sameRange, type LinePin, type useFileShortcuts } from './shortcuts'

export function useVerifiedLines(source?: Preview, pin?: LinePin) {
  const [checked, setChecked] = useState<{ source: Preview; pin: LinePin; matches: boolean }>()
  const comparable = source && pin && !source.binary && !source.truncated && source.path === pin.path
  useEffect(() => {
    if (!source || !pin || !comparable) {
      setChecked(undefined)
      return
    }
    let active = true
    lineFingerprint(pin, source)
      .catch(() => undefined)
      .then((hash) => {
        if (active) setChecked({ source, pin, matches: hash === pin.hash })
      })
    return () => {
      active = false
    }
  }, [source, pin, comparable])
  if (!pin || !source) return
  if (!comparable) return 'changed'
  if (checked?.source !== source || checked.pin !== pin) return 'checking'
  return checked.matches ? 'verified' : 'changed'
}

export function PinLines({
  source,
  start,
  end,
  shortcuts,
}: {
  source: Preview
  start: number
  end: number
  shortcuts: ReturnType<typeof useFileShortcuts>
}) {
  const { lines } = shortcuts
  const [status, setStatus] = useState<'saving' | 'failed'>()
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  if (!shortcuts.ready || !relativeFile(source.path)) return null
  const range = { path: source.path, start, end }
  const existing = lines.items.find((pin) => sameRange(pin, range))
  const label = existing ? 'Unpin lines' : 'Pin lines'
  const unavailable = source.truncated
    ? 'Only complete file previews can be pinned by line.'
    : !globalThis.crypto?.subtle
      ? 'Use localhost or HTTPS to pin lines.'
      : lines.items.length >= pinLimit
        ? 'Unpin a range first. Up to ' + pinLimit + ' line pins per checkout.'
        : ''
  const Icon = existing ? BookmarkCheck : Bookmark
  async function toggle() {
    if (existing) return lines.change(existing, false)
    setStatus('saving')
    try {
      const hash = await lineFingerprint(range, source)
      if (active.current) {
        lines.change({ ...range, hash }, true)
        setStatus(undefined)
      }
    } catch {
      if (active.current) setStatus('failed')
    }
  }
  return (
    <>
      <button
        type="button"
        className="icon-btn files-pin"
        title={existing ? label : unavailable || 'Pin lines for Files and Quick search'}
        aria-label={label}
        aria-pressed={!!existing}
        disabled={!existing && (!!unavailable || status === 'saving')}
        onClick={toggle}
      >
        <Icon size={15} />
      </button>
      {status === 'failed' && <span role="alert">Pin failed</span>}
    </>
  )
}
