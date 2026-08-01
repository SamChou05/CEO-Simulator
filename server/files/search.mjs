import { excerpt } from './excerpt.mjs'
import { examples } from './demo.mjs'
import { readPreview } from './preview.mjs'
import { pages, stale } from './pages.mjs'

const hitLimit = 100
const fileLimit = 750
const byteLimit = 8 * 1024 * 1024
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

function collect(path, { text, truncated }, pattern, matches, resume) {
  // Skip straight to a hit, then advance both cursors past its line. Even a
  // preview with 250,000 blank lines needs no array of lines or occurrences.
  const newline = /\r\n?|\n/g
  let line = resume?.line ?? 1
  let start = resume?.start ?? 0
  newline.lastIndex = start
  pattern.lastIndex = start
  for (let hit; (hit = pattern.exec(text));) {
    if (matches.length === hitLimit) return { line, start, text }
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
}

export async function searchFiles(cwd, { entries, omitted }, pattern, binding, cursor) {
  const matches = []
  const paths = [...entries.keys()].sort()
  const page = pages(paths, [binding, pattern.source, pattern.flags], cursor)
  const reasons = new Set()
  if (omitted) reasons.add(unavailable)
  const budget = { remaining: byteLimit }
  let scanned = 0
  let nextCursor
  // Read one verified descriptor at a time, in deterministic path order.
  // Attempted files count against the cap even if no text can be returned.
  for (let index = page.index; index < paths.length; index++) {
    if (index - page.index === fileLimit) {
      reasons.add('750 file limit reached.')
      nextCursor = page.next(index)
      break
    }
    const path = paths[index]
    const resume = index === page.index && page.resume
    let file
    try {
      file = cwd ? await readPreview(cwd, path, budget) : { text: examples.get(path) }
    } catch {
      if (resume) throw new Error(stale)
      reasons.add(unavailable)
      continue
    }
    if (resume && !resume.unchanged(file)) throw new Error(stale)
    if (!file) {
      reasons.add('8 MiB read limit reached.')
      nextCursor = page.next(index)
      break
    }
    if (file.binary) {
      reasons.add('Binary files skipped.')
      continue
    }
    if (file.truncated) reasons.add('Large files limited to 256 KiB.')
    scanned++
    const more = collect(path, file, pattern, matches, resume)
    if (more || (matches.length === hitLimit && index + 1 < paths.length)) {
      reasons.add('100 matching lines reached.')
      nextCursor = more ? page.next(index, more) : page.next(index + 1)
      break
    }
  }
  const skipped = omitted + paths.length - page.index - scanned
  // Going back to page one must still verify the original checkout and scope.
  const firstCursor = nextCursor && !cursor ? page.next(0) : undefined
  return {
    matches,
    scanned,
    skipped,
    partial: reasons.size > 0,
    reasons: [...reasons],
    firstCursor,
    nextCursor,
  }
}
