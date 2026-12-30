type Chunk = { kind: 'same' | 'remove' | 'add'; text: string }
type Span = { kind: Chunk['kind']; start: number; end: number }
type Token = { index: number; segment: string }
type Match = { left: number; right: number; length: number }

// Cover both sides of the largest permitted pane edit. Search work is
// still bounded by the edit-distance and comparison budgets below.
const maxTextLength = 2 * 48_000
const maxEditSteps = 256
const maxComparisons = 500_000
const words = new Intl.Segmenter(undefined, { granularity: 'word' })
const whitespace = /\s/u

function tokens(text: string): Token[] {
  const result: Token[] = []
  for (const { index, segment } of words.segment(text)) {
    if (!/^\s+$/u.test(segment)) result.push({ index, segment })
  }
  return result
}

const leadingSpace = (text: string) => /^\s+/u.exec(text)?.[0] ?? ''

function trailingSpace(text: string): string {
  let start = text.length
  while (start > 0 && whitespace.test(text[start - 1])) start--
  return text.slice(start)
}

const shared = (a: string, b: string) => (a === b ? a : '')

function previousDiagonal(frontier: Int32Array, offset: number, diagonal: number, step: number) {
  return diagonal === -step ||
    (diagonal !== step && frontier[offset + diagonal - 1] < frontier[offset + diagonal + 1])
    ? diagonal + 1
    : diagonal - 1
}

// Myers' shortest edit path, bounded by both edit distance and comparisons.
// The frontier stores the furthest left-side index reached on each diagonal.
function matchingRuns(left: Token[], right: Token[], start: number, leftEnd: number, rightEnd: number) {
  const width = leftEnd - start
  const height = rightEnd - start
  if (!width || !height || Math.abs(width - height) > maxEditSteps) return []
  const limit = Math.min(maxEditSteps, width + height)
  const offset = limit + 1
  const frontier = new Int32Array(2 * offset + 1)
  const trace: Int32Array[] = []
  let budget = maxComparisons
  for (let step = 0; step <= limit; step++) {
    trace.push(frontier.slice())
    for (let diagonal = -step; diagonal <= step; diagonal += 2) {
      const previous = previousDiagonal(frontier, offset, diagonal, step)
      let x = frontier[offset + previous] + (previous < diagonal ? 1 : 0)
      let y = x - diagonal
      while (x < width && y < height) {
        if (--budget < 0) return []
        if (left[start + x].segment !== right[start + y].segment) break
        x++
        y++
      }
      if (x === width && y === height) {
        const matches: Match[] = []
        // Rewind the saved frontiers, keeping only the unchanged runs.
        for (let move = step; move >= 0; move--) {
          const diagonal = x - y
          const saved = trace[move]
          const previous = previousDiagonal(saved, offset, diagonal, move)
          const previousX = saved[offset + previous]
          const previousY = previousX - previous
          const length = Math.min(x - previousX, y - previousY)
          if (length > 0) matches.push({ left: start + x - length, right: start + y - length, length })
          x = previousX
          y = previousY
        }
        return matches.reverse()
      }
      frontier[offset + diagonal] = x
    }
  }
  return []
}

export function revisionDiff(before: string, after: string): Chunk[] {
  if (before === after) return before ? [{ kind: 'same', text: before }] : []
  const spans: Span[] = []
  function append(kind: Chunk['kind'], start: number, end: number) {
    if (start === end) return
    const last = spans.at(-1)
    if (last?.kind === kind && last.end === start) last.end = end
    else spans.push({ kind, start, end })
  }
  function chunks() {
    return spans.map(({ kind, start, end }) => ({
      kind,
      text: (kind === 'add' ? after : before).slice(start, end),
    }))
  }
  if (before.length + after.length > maxTextLength) {
    append('remove', 0, before.length)
    append('add', 0, after.length)
    return chunks()
  }
  // Whitespace takes part in reconstruction, but never competes with a word
  // for alignment. In particular, line wrapping should not hide equal words.
  const left = tokens(before)
  const right = tokens(after)
  let prefix = 0
  while (prefix < left.length && prefix < right.length && left[prefix].segment === right[prefix].segment)
    prefix++
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > prefix && rightEnd > prefix && left[leftEnd - 1].segment === right[rightEnd - 1].segment) {
    leftEnd--
    rightEnd--
  }

  const matches = matchingRuns(left, right, prefix, leftEnd, rightEnd)
  if (prefix) matches.unshift({ left: 0, right: 0, length: prefix })
  if (leftEnd < left.length) matches.push({ left: leftEnd, right: rightEnd, length: left.length - leftEnd })
  let beforeAt = 0
  let afterAt = 0
  function gap(beforeEnd: number, afterEnd: number) {
    const removed = before.slice(beforeAt, beforeEnd)
    const added = after.slice(afterAt, afterEnd)
    if (removed === added) {
      append('same', beforeAt, beforeEnd)
      return
    }
    const lead = shared(leadingSpace(removed), leadingSpace(added)).length
    const tail = shared(trailingSpace(removed.slice(lead)), trailingSpace(added.slice(lead))).length
    append('same', beforeAt, beforeAt + lead)
    append('remove', beforeAt + lead, beforeEnd - tail)
    append('add', afterAt + lead, afterEnd - tail)
    append('same', beforeEnd - tail, beforeEnd)
  }
  for (const match of matches) {
    for (let index = 0; index < match.length; index++) {
      const a = left[match.left + index]
      const b = right[match.right + index]
      gap(a.index, b.index)
      beforeAt = a.index + a.segment.length
      afterAt = b.index + b.segment.length
      append('same', a.index, beforeAt)
    }
  }
  gap(before.length, after.length)
  return chunks()
}
