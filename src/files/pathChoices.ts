import { digest } from '../digest'
import { citationFor, sourceLines, type Preview } from './excerpts'
import { lineFingerprint } from './lineFingerprint'
import { fileScope, readPins, relativeFile, sameRange, type LinePin } from './shortcuts'
import type { Project } from '../types'

export type PathListing = {
  branch: string
  checkoutId: string
  files: { path: string }[]
  truncated: boolean
}

function scopeKey(p: Project, workerId: string, list: PathListing) {
  return digest(fileScope(p, workerId, list)).catch(() => list.checkoutId)
}

export async function lineChoices(p: Project, workerId: string, list: PathListing) {
  const scope = await scopeKey(p, workerId, list)
  const listed = new Set(list.files.map((file) => file.path))
  return readPins(scope)
    .lines.filter((pin) => listed.has(pin.path))
    .map((pin) => ({
      path: pin.path,
      pinned: true,
      citation: citationFor(pin.path, pin.start, pin.end),
      pin,
      scope,
    }))
}

export function stillPinned(scope: string, selected: LinePin) {
  return readPins(scope).lines.some((pin) => sameRange(pin, selected) && pin.hash === selected.hash)
}

export async function matchesPin(source: Preview, pin: LinePin) {
  if (
    source.path !== pin.path ||
    source.binary !== false ||
    source.truncated !== false ||
    pin.end > sourceLines(source.text).length
  )
    return false
  return (await lineFingerprint(pin, source)) === pin.hash
}

// Pins affect ordering only. Even a pinned path must be present in the
// current checkout's safe listing before it can appear in a picker.
export async function pathChoices(p: Project, workerId: string, list: PathListing, match: string) {
  const key = await scopeKey(p, workerId, list)
  const pins = readPins(key)
  const preferred = new Set([...pins.paths, ...pins.lines.map((pin) => pin.path)])
  const paths = new Set<string>()
  for (const file of list.files)
    if (relativeFile(file.path) && file.path.toLowerCase().includes(match)) paths.add(file.path)
  return [...paths]
    .map((path) => ({ path, pinned: preferred.has(path) }))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned))
}
