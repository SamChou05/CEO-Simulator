import type { Target } from './Lines'
import { relativeFile } from './shortcuts'

export type FileLocation = { path: string; start: number; end: number; column?: number }

function positive(value: number) {
  return Number.isSafeInteger(value) && value > 0
}

// Only interpret a suffix after the caller has checked for a literal filename.
// Keep each candidate's spelling, including spaces and zero-padded digits.
export function parseLocation(value: string): FileLocation[] {
  if (typeof value !== 'string' || value.length > 256 || !relativeFile(value)) return []
  const hash = /^(.*)#L(\d+)(?:-L(\d+))?$/.exec(value)
  const match = hash || /^(.*?):(\d+)(?::(\d+))?$/.exec(value)
  if (!match) return []
  const [, path, first, second] = match
  if (!relativeFile(path) || /^[a-z][a-z\d+.-]*:/i.test(path)) return []
  // Reject malformed addresses like src/main:-2:3 or src/main::3 instead
  // of treating their invalid coordinate as part of another filename.
  if (!hash && /:[\s\d+.-]*$/.test(path)) return []
  const start = Number(first)
  const end = hash && second ? Number(second) : start
  if (!positive(start) || !positive(end) || end < start) return []
  if (hash || !second) return [{ path, start, end }]

  const column = Number(second)
  const longer = path + ':' + first
  if (!positive(column) || !relativeFile(longer)) return []
  return [
    { path, start, end, column },
    { path: longer, start: column, end: column },
  ]
}

export function lineTarget(
  { start, end, column }: FileLocation,
  lines: string[],
  partialLine: boolean,
): Target | undefined {
  const complete = lines.length - (partialLine ? 1 : 0)
  if (!positive(start) || !positive(end) || start > end || end > complete) return
  const target = { line: end, rangeStart: start }
  if (column === undefined) return target
  if (start !== end || !positive(column)) return

  // Columns count UTF-16 units. A low surrogate cannot start a character.
  const from = column - 1
  const point = lines[end - 1].codePointAt(from)
  if (point === undefined || (point >= 0xd800 && point <= 0xdfff)) return
  return { ...target, from, to: from + (point > 0xffff ? 2 : 1) }
}

export type Lookup = (query: string) => Promise<{ files: { path: string }[]; truncated: boolean }>

// References in a reply or terminal are untrusted. Do not guess between
// a literal Git name, a line or a column, even when the list was capped.
export function locationProblem(
  list: Awaited<ReturnType<Lookup>>,
  address: string,
  path: string,
  candidates: FileLocation[],
) {
  const names = new Set([address, ...candidates.map((c) => c.path)])
  const matches = list.files.filter((file) => names.has(file.path))
  if (list.truncated !== false || matches.length > 1 || (matches.length && matches[0].path !== path))
    return 'This location is ambiguous. Choose the exact file in Files and use Go to line.'
  if (!matches.length) return 'File unavailable. Check the path and capitalization in this checkout.'
}
type Resolution = { path: string; location?: FileLocation } | { options: FileLocation[] }

// A filtered listing covers all three possible names, including a literal
// suffix created since Files opened. Never use a failed read as a signal to
// retry a different file. For a capped list, explicitly check the full name.
export async function resolveLocation(
  input: string,
  candidates: FileLocation[],
  lookup: Lookup,
  choice?: FileLocation,
): Promise<Resolution> {
  function literal() {
    if (choice) throw new Error('A file now has the full name. Check the filter and try again.')
    return { path: input }
  }
  const list = await lookup(candidates[0].path)
  const contains = (name: string) => list.files.some((f) => f.path === name)
  if (contains(input)) return literal()
  if (list.truncated) {
    const exact = await lookup(input)
    if (exact.files.some((f) => f.path === input)) return literal()
    if (exact.truncated) throw new Error('Too many matching filenames. Open the file and use Go to line.')
  }
  const options = candidates.filter(({ path }) => list.truncated || contains(path))
  if (!choice && options.length > 1) return { options }
  const location = choice ? options.find((item) => item.path === choice.path) : options[0]
  if (!location) throw new Error('No exact file found. Check the path and capitalization.')
  return { path: location.path, location }
}
