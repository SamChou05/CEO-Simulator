import { digest } from '../digest'
import type { Preview } from './excerpts'
import type { LinePin } from './shortcuts'

type Range = Omit<LinePin, 'hash'>

// A range refers to the complete text the user saw. Include its coordinates
// so an edited preference cannot silently select a different part of a file.
export function lineFingerprint({ path, start, end }: Range, source: Preview) {
  return digest(JSON.stringify([path, start, end, source.size, source.text]))
}
