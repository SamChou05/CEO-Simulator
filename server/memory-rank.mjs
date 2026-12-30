import { privateText } from './files/private.mjs'

const maxResults = 10
const textBudget = 4096
const words = new Intl.Segmenter('en', { granularity: 'word' })
const filler = new Set(
  (
    'a an the and or of at for from in on to with as by about into my our your i me we you it its this that ' +
    'is are was were be do does did have has can could would should will must please tell show give find ' +
    'what which who where when why how many often ' +
    '的 了 是 請問 请问 什麼 什么 何时 何時 の は いつ です か'
  ).split(' '),
)
const unsafe = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Bidi_Control}]/u

function readable(text, max) {
  if (typeof text !== 'string' || text.length > max || !text.isWellFormed() || unsafe.test(text)) return false
  const normalized = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
  return (
    !privateText(normalized) &&
    !/\b(?:bearer\s+\S+|(?:password|passphrase|secret|token|api[ _-]?key|authorization|cookie)\s*(?:[:=]|is\b)|(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{6,})/iu.test(
      normalized,
    )
  )
}

function terms(text) {
  const result = []
  let previous
  for (const { segment, isWordLike } of words.segment(text.normalize('NFKC'))) {
    if (!isWordLike) continue
    const term = segment.toLowerCase().replace(/['’]s$/u, '')
    // Keep short labels such as Client A and Phase I, including lowercase searches.
    const label = /^[ai]$/.test(term) && /^(client|customer|group|phase|project|team|version)$/.test(previous)
    if (label || !filler.has(term)) result.push(term)
    previous = term
  }
  return result
}

// Resolve revisions before matching. A correction can remove the only
// occurrence of a search term. Never fall back to the older text in that case.
function current(items) {
  const latest = new Map()
  for (const item of items) {
    if (typeof item?.id !== 'string' || !item.id || !Number.isSafeInteger(item.revision) || item.revision < 1)
      continue
    const prior = latest.get(item.id)
    if (!prior || item.revision > prior.revision) latest.set(item.id, { revision: item.revision, item })
    else if (item.revision === prior.revision && item !== prior.item) prior.item = null
  }
  return latest.values()
}

// Match common task nouns across singular and plural only for approved,
// general guidance. Never stem client names, facts, source IDs or codes.
function taskWord(word) {
  return /^(?:updates|reports|tasks|documents|deadlines|invoices|owners|blockers|meetings|projects|records|drafts|notes|sources|goals|issues)$/.test(
    word,
  )
    ? word.slice(0, -1)
    : word
}

function evidence(item, query, pairs, qualifiers, general) {
  const reusable = item.scope === 'personal' && (item.kind === 'procedure' || item.kind === 'preference')
  if (reusable) ({ query, pairs } = general)
  const matched = new Set()
  const adjacent = new Set()
  let previous
  let occurrences = 0
  for (const word of terms(item.text)) {
    const term = reusable ? taskWord(word) : word
    if (query.has(term)) {
      occurrences++
      matched.add(term)
      if (previous && pairs.has(previous + ' ' + term)) adjacent.add(previous + ' ' + term)
    }
    previous = term
  }
  // Require every keyword for short lookups. Longer questions can contain
  // extra context. Only explicitly generalized formats and procedures can
  // match two separate task terms without matching the rest of the request.
  const required = Math.ceil(query.size * 0.8)
  if (matched.size < required && !(reusable && matched.size >= 2)) return
  if (!reusable && qualifiers.some((term) => !matched.has(term))) return
  return {
    item,
    reusable,
    matches: matched.size,
    pairs: adjacent.size,
    repeated: occurrences > 2 * matched.size,
  }
}

function compare(a, b) {
  return (
    b.matches - a.matches ||
    b.pairs - a.pairs ||
    Number(a.repeated) - Number(b.repeated) ||
    b.item.updatedAt - a.item.updatedAt ||
    a.item.text.length - b.item.text.length ||
    (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0)
  )
}

// The store supplies only currently authorized items with safe provenance.
// Match text only. Return whole, original records so citations stay exact.
export function rankMemory(authorizedItems, queryString, limit = 5) {
  if (
    !Array.isArray(authorizedItems) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    !readable(queryString, 4000)
  )
    return []
  const tokens = terms(queryString)
  if (!tokens.length) return []
  const query = new Set(tokens)
  const pairs = new Set(tokens.slice(1).map((term, i) => tokens[i] + ' ' + term))
  // A missing code or number can identify a different client or version,
  // even when all other words in a long query match.
  const qualifiers = [...query].filter((term) => /^[a-z]$|\p{N}/u.test(term))
  const normalized = tokens.map(taskWord)
  const general = {
    query: new Set(normalized),
    pairs: new Set(normalized.slice(1).map((term, i) => normalized[i] + ' ' + term)),
  }
  const hits = []
  for (const { item } of current(authorizedItems)) {
    if (!item || !Number.isSafeInteger(item.updatedAt) || !readable(item.text, textBudget)) continue
    const hit = evidence(item, query, pairs, qualifiers, general)
    if (hit) hits.push(hit)
  }
  const selected = []
  const seen = new Set()
  let remaining = textBudget
  hits.sort(compare)
  for (const { item, matches, reusable } of hits) {
    // Avoid padding a precise lookup with facts missing a qualifier, while
    // retaining competing evidence with the same coverage.
    if (!reusable && matches < hits[0].matches) continue
    const key = item.text.trim().replace(/\s+/gu, ' ')
    if (seen.has(key) || item.text.length > remaining) continue
    selected.push(item)
    seen.add(key)
    remaining -= item.text.length
    if (selected.length === Math.min(limit, maxResults)) break
  }
  return selected
}
