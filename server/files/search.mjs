import { examples } from './demo.mjs'
import { readPreview } from './preview.mjs'

const hitLimit = 100
const fileLimit = 750
const byteLimit = 8 * 1024 * 1024
const snippetLimit = 240
const unavailable = 'Private or unavailable files skipped.'

export function literalPattern(query, caseSensitive = false) {
  if (
    typeof query !== 'string' ||
    query.length > 128 ||
    !query.trim() ||
    !query.isWellFormed() ||
    /[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(query)
  )
    throw new Error('Enter 1–128 characters of text on a single line.')
  if (typeof caseSensitive !== 'boolean') throw new Error('Choose whether to match case.')
  // Match the original text so Unicode case folding never shifts source offsets.
  return new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&'), caseSensitive ? 'gu' : 'giu')
}

function excerpt(row, offset, length, truncated) {
  let start = 0
  let end = row.length
  if (end + Number(truncated) > snippetLimit) {
    const width = snippetLimit - 2 // reserve an ellipsis at each edge
    start = Math.max(0, Math.min(end - width, offset - Math.floor((width - length) / 2)))
    end = start + width
    // Keep both ends on UTF-16 character boundaries.
    if (/[\udc00-\udfff]/.test(row[start])) start++
    if (/[\ud800-\udbff]/.test(row[end - 1])) end--
  }
  const prefix = start ? '…' : ''
  const snippet = prefix + row.slice(start, end) + (truncated || end < row.length ? '…' : '')
  const from = prefix.length + offset - start
  return { snippet, from, to: from + length }
}

function collect(path, { text, truncated }, pattern, matches) {
  // Skip straight to a hit, then advance both cursors past its line. Even a
  // preview with 250,000 blank lines needs no array of lines or occurrences.
  const newline = /\r\n?|\n/g
  let line = 1
  let start = 0
  pattern.lastIndex = 0
  for (let hit; (hit = pattern.exec(text));) {
    if (matches.length === hitLimit) return false
    let next = newline.exec(text)
    while (next && next.index < hit.index) {
      line++
      start = newline.lastIndex
      next = newline.exec(text)
    }
    const offset = hit.index - start
    const row = text.slice(start, next?.index)
    matches.push({
      path,
      line,
      column: offset + 1,
      ...excerpt(row, offset, hit[0].length, !next && truncated),
    })
    if (!next) break
    line++
    start = newline.lastIndex
    pattern.lastIndex = start
  }
  return true
}

export async function searchFiles(cwd, { entries, omitted }, pattern) {
  const matches = []
  const paths = [...entries.keys()].sort()
  const reasons = new Set()
  if (omitted) reasons.add(unavailable)
  const budget = { remaining: byteLimit }
  let scanned = 0
  // Read one verified descriptor at a time, in deterministic path order.
  // Attempted files count against the cap even if no text can be returned.
  for (const [index, path] of paths.entries()) {
    if (index === fileLimit) {
      reasons.add('750 file limit reached.')
      break
    }
    let file
    try {
      file = cwd ? await readPreview(cwd, path, budget) : { text: examples.get(path) }
    } catch {
      reasons.add(unavailable)
      continue
    }
    if (!file) {
      reasons.add('8 MiB read limit reached.')
      break
    }
    if (file.binary) {
      reasons.add('Binary files skipped.')
      continue
    }
    if (file.truncated) reasons.add('Large files limited to 256 KiB.')
    scanned++
    if (!collect(path, file, pattern, matches) || (matches.length === hitLimit && index + 1 < paths.length)) {
      reasons.add('100 matching lines reached.')
      break
    }
  }
  const skipped = omitted + entries.size - scanned
  return { matches, scanned, skipped, partial: reasons.size > 0, reasons: [...reasons] }
}
