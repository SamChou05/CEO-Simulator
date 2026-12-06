// Keep terminators in the comparison, including a missing newline at EOF.
function lines(text: string) {
  return text ? text.split(/(?<=\n)|(?<=\r)(?!\n)/) : []
}

type Row = { left?: number; right?: number; changed: boolean }
type Match = { left: number; right: number; previous?: Match }

// Hunt–Szymanski. Match equal lines in order, then pair the intervening
// replacements. Bound work on repetitive files by skipping very common
// anchors when the number of potential matches would be quadratic.
export function compareLines(first: string, second: string) {
  const left = lines(first)
  const right = lines(second)
  let start = 0,
    end = left.length,
    other = right.length
  while (start < end && left[start] === right[start]) start++
  while (end > start && other > start && left[end - 1] === right[other - 1]) {
    end--
    other--
  }
  const positions = new Map<string, number[]>()
  for (let j = other - 1; j >= start; j--) {
    const hits = positions.get(right[j])
    if (hits) hits.push(j)
    else positions.set(right[j], [j])
  }
  const maxHits = Math.max(1, Math.floor(300000 / (end - start)))
  const best: Match[] = []
  for (let i = start; i < end; i++) {
    const hits = positions.get(left[i])
    if (!hits || hits.length > maxHits) continue
    for (const j of hits) {
      let lo = 0,
        hi = best.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (best[mid].right < j) lo = mid + 1
        else hi = mid
      }
      if (best[lo]?.right !== j) best[lo] = { left: i, right: j, previous: best[lo - 1] }
    }
  }
  const matches = []
  for (let m = best.at(-1); m; m = m.previous) matches.push(m)
  const rows: Row[] = []
  let a = 0,
    b = 0,
    additions = 0,
    deletions = 0
  function until(x: number, y: number) {
    while (a < x || b < y) {
      const changed = a >= x || b >= y || left[a] !== right[b]
      if (changed && a < x) deletions++
      if (changed && b < y) additions++
      rows.push({ left: a < x ? a++ : undefined, right: b < y ? b++ : undefined, changed })
    }
  }
  for (const match of matches.reverse()) {
    until(match.left, match.right)
    rows.push({ left: a++, right: b++, changed: false })
  }
  until(end, other)
  until(left.length, right.length)
  return { left, right, rows, additions, deletions }
}

// Retain three lines on either side of a change, even around insertions.
export function withContext(rows: Row[]) {
  const result: (Row | number)[] = []
  for (let i = 0; i < rows.length;) {
    if (rows[i].changed) {
      result.push(rows[i++])
      continue
    }
    const start = i
    while (i < rows.length && !rows[i].changed) i++
    const from = start ? start + 3 : start
    const to = i < rows.length ? i - 3 : i
    if (to - from > 1) result.push(...rows.slice(start, from), to - from, ...rows.slice(to, i))
    else result.push(...rows.slice(start, i))
  }
  return result
}
