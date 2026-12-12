// Browser preview and dispatch must agree on order, source, Unicode boundaries
// and byte limits, including JSON escaping. Only complete tasks supply results.
export const wire = (data) => JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
const limit = 192 * 1024
export const reportId = (index) => 'R' + (index + 1)

const encoder = new TextEncoder()
const bytesOf = (row) => encoder.encode(wire(row)).byteLength

export function sourceAttempt(dep) {
  const last = dep.attempts?.at(-1)
  return last?.id && last.worker === dep.worker ? { id: last.id, status: last.status } : undefined
}

// Keep the previous 3,500 UTF-16 units without splitting a surrogate pair.
// An interrupted or rejected report must not survive as an accepted result.
function report(dep, index, budget = Infinity) {
  const result = dep.status === 'completed' && typeof dep.result === 'string' && dep.result
  const text = result || dep.title
  const excerpt = (tail) => ({
    id: reportId(index),
    source: result ? 'result' : 'title',
    text: tail,
    truncated: tail.length < text.length,
  })
  let start = Math.max(0, text.length - 3500)
  if (start && /[\uDC00-\uDFFF]/.test(text[start])) start++
  const tail = text.slice(start)
  const full = excerpt(tail)
  if (budget === Infinity || bytesOf(full) <= budget) return full

  // Find the longest suffix that fits after JSON encoding and tag escaping.
  const chars = Array.from(tail)
  let low = 1
  let high = chars.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (bytesOf(excerpt(chars.slice(mid).join(''))) > budget) low = mid + 1
    else high = mid
  }
  if (low >= chars.length)
    throw new Error('Too many prerequisite reports. Reduce the assignment dependencies.')
  return excerpt(chars.slice(low).join(''))
}

/**
 * @param {{id?:string,status:string,title:string,result?:string}[]} deps
 * @param {string[]} [omitResults]
 */
export function prerequisiteReports(deps, omitResults = []) {
  // Keep the scheduler's source numbers, even across gaps. Omitted reports
  // spend no bytes and can't force shorter excerpts for the remaining rows.
  const omitted = new Set(Array.isArray(omitResults) ? omitResults : [])
  const included = Array.from(deps.entries()).filter(([, dep]) => !omitted.has(dep.id))
  // Preserve all tails if possible. On overflow share the encoded budget
  // equally. Count one separator per row and one extra byte for brackets.
  let reports = []
  let bytes = 1
  for (const [index, dep] of included) {
    const row = report(dep, index)
    bytes += bytesOf(row) + 1
    if (bytes > limit) {
      const budget = Math.floor((limit - 1) / included.length) - 1
      reports = included.map(([index, dep]) => report(dep, index, budget))
      break
    }
    reports.push(row)
  }
  return reports
}
