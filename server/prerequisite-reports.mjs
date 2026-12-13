import { splitImportedResult } from './imported-result.mjs'

// Browser preview and dispatch must agree on order, source, Unicode boundaries
// and byte limits, including JSON escaping. Only complete tasks supply results.
export const wire = (data) => JSON.stringify(data).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
const limit = 192 * 1024
const maxUnits = 3500
const share = (count) => Math.floor((limit - 1) / count) - 1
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
  let start = Math.max(0, text.length - maxUnits)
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

function select(deps, omitResults = [], workers = []) {
  // Keep the scheduler's source numbers, even across gaps. Omitted reports
  // spend no bytes and can't force shorter excerpts for the remaining rows.
  const omitted = new Set(Array.isArray(omitResults) ? omitResults : [])
  const imported = new Set(workers.filter((w) => w.imported).map((w) => w.id))
  // Older projects stored the imported thread's action in its result. Strip
  // it before excerpting, without altering any saved review or its digest.
  const included = []
  for (const [index, dep] of deps.entries()) {
    if (omitted.has(dep.id)) continue
    const attempt = imported.has(dep.worker) && sourceAttempt(dep)
    if (
      attempt &&
      dep.status === 'completed' &&
      typeof dep.result === 'string' &&
      dep.result.includes('RELAY_')
    ) {
      const { result } = splitImportedResult(dep.result, attempt.id)
      included.push([index, { ...dep, result }])
    } else included.push([index, dep])
  }
  return included
}

/**
 * @param {{id?:string,worker?:string,status:string,title:string,result?:string,attempts?:{id:string,worker:string}[]}[]} deps
 * @param {string[]} [omitResults]
 * @param {{id:string,imported?:boolean}[]} [workers]
 */
export function prerequisiteReports(deps, omitResults = [], workers = []) {
  return fit(select(deps, omitResults, workers))
}

/** @returns {ReturnType<typeof report>[]} */
function fit(included) {
  // Preserve all tails if possible. On overflow share the encoded budget
  // equally. Count one separator per row and one extra byte for brackets.
  let reports = []
  let bytes = 1
  for (const [index, dep] of included) {
    const row = report(dep, index)
    bytes += bytesOf(row) + 1
    if (bytes > limit) {
      const budget = share(included.length)
      reports = included.map(([index, dep]) => report(dep, index, budget))
      break
    }
    reports.push(row)
  }
  return reports
}

// For an unchanged selection, a finished excerpt has just two possible
// lengths. Pending results can tip the batch into or out of equal shares.
// Keep alternatives out of the turn payload and use only filtered sources.
/** @param {Parameters<typeof prerequisiteReports>} args */
export function prerequisitePreview(...args) {
  const included = select(...args)
  const reports = fit(included)
  /** @type {Map<string, string>} */
  const alternatives = new Map()
  const preview = { reports, alternatives }
  const pending = ([, dep]) => dep.status !== 'completed' && dep.status !== 'cancelled'
  if (!included.some(pending)) return preview

  // Bound each unknown row by an empty title and a full escaped result.
  // An escaped tag or control takes at most six bytes per UTF-16 unit.
  let minimum = 1
  let maximum = 1
  for (const entry of included) {
    const [index, dep] = entry
    if (pending(entry)) {
      const empty = { id: reportId(index), source: 'title', text: '', truncated: false }
      minimum += bytesOf(empty) + 1
      maximum += bytesOf({ ...empty, source: 'result' }) + 6 * maxUnits + 1
    } else {
      const bytes = bytesOf(report(dep, index)) + 1
      minimum += bytes
      maximum += bytes
    }
  }
  if (minimum > limit || maximum <= limit) return preview

  const budget = share(included.length)
  for (const [position, [index, dep]] of included.entries()) {
    if (dep.status !== 'completed' && dep.status !== 'cancelled') continue
    const current = reports[position]
    const full = report(dep, index)
    const alternate = full.text === current.text ? report(dep, index, budget) : full
    if (alternate.text !== current.text) alternatives.set(current.id, alternate.text)
  }
  return preview
}
