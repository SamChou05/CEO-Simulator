import { randomUUID } from 'node:crypto'
import { accountId, belongsTo } from './accounts/routing.mjs'
import { identifier as validId, ownedAttempt } from './attempt-evidence.mjs'
import { requestDigest } from './request-digest.mjs'
import { check } from './validation.mjs'

// Search only current, unambiguous brief entries. Never serialize the note
// itself: it can include edit history, linked chats and other private sources.
const pageSize = 5
const maxExcerpt = 384
const maxRead = 2048
const invalid = 'Search with a literal query and optional kind or read an exact ID and revision.'
const unavailable = 'That entry is unavailable or changed. Search the brief again.'
const identifier = (id) =>
  typeof id === 'string' && id.length <= 256 && id.trim() && !/[\x00-\x1f\x7f]/.test(id)
const revision = (n) => (n.revision === undefined ? 1 : n.revision)
const kind = (n) => (n.decision ? 'decision' : 'finding')
const positive = (n) => Number.isSafeInteger(n) && n > 0

function current(notes) {
  const seen = new Set(),
    duplicates = new Set()
  for (const n of notes) {
    if (seen.has(n.id)) duplicates.add(n.id)
    seen.add(n.id)
  }
  return notes.filter(
    (n) =>
      identifier(n.id) &&
      !duplicates.has(n.id) &&
      !n.withdrawn &&
      positive(revision(n)) &&
      Number.isSafeInteger(n.at) &&
      typeof n.text === 'string' &&
      n.text.trim() &&
      n.text.isWellFormed(),
  )
}

// The full team view and explicit lookup must agree about withdrawn,
// ambiguous and malformed records. Keep private sources and proposals local.
export function teamFindings(p) {
  return current(p.notes)
    .slice(0, 10)
    .map(({ id, worker, text, at, decision, revision, updatedAt }) => ({
      id,
      worker,
      text,
      at,
      decision,
      revision,
      updatedAt,
    }))
}

const boundary = (s, index) =>
  index > 0 && index < s.length && /[\uDC00-\uDFFF]/.test(s[index]) ? index - 1 : index

function excerpt(n, start, limit, entries) {
  const end = boundary(n.text, Math.min(n.text.length, start + limit))
  const fields = { id: n.id, kind: kind(n), revision: revision(n), at: n.at }
  const truncated = start > 0 || end < n.text.length
  // Keep the actual UTF-16 slice bounds locally. Identical text may occur
  // more than once, so the returned excerpt cannot recover its position.
  entries.push({ ...fields, truncated, ...(truncated && { range: { start, end } }) })
  return { ...fields, text: n.text.slice(start, end), truncated }
}

function read(notes, a, entries) {
  const { id, revision: version, offset = 0 } = a
  check(
    Object.keys(a).every((k) => ['id', 'revision', 'offset'].includes(k)) &&
      identifier(id) &&
      positive(version) &&
      Number.isSafeInteger(offset) &&
      offset >= 0,
    invalid,
  )
  const note = notes.find((n) => n.id === id && revision(n) === version)
  check(note && offset < note.text.length && boundary(note.text, offset) === offset, unavailable)
  const entry = excerpt(note, offset, maxRead, entries)
  const end = offset + entry.text.length
  return { entry, ...(end < note.text.length && { nextOffset: end }) }
}

export function lookupNotes(p, a) {
  return prepareLookup(p, a).value
}

export function prepareLookup(p, a) {
  check(a && typeof a === 'object' && !Array.isArray(a), invalid)
  const entries = []
  if (Object.hasOwn(a, 'id')) return { value: read(current(p.notes), a, entries), entries }
  const { query, kind: filter, cursor } = a
  check(
    Object.keys(a).every((k) => ['query', 'kind', 'cursor'].includes(k)) &&
      typeof query === 'string' &&
      query.length <= 128 &&
      query.trim() &&
      query.isWellFormed() &&
      (filter === undefined || filter === 'decision' || filter === 'finding'),
    invalid,
  )
  const pattern = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const rows = []
  for (const n of current(p.notes)) {
    if (filter && kind(n) !== filter) continue
    const match = pattern.exec(n.text)
    if (match) rows.push({ n, start: boundary(n.text, Math.max(0, match.index - 96)) })
  }
  // An offset alone could skip results after a revision or removal.
  const version = requestDigest([
    p.id,
    query,
    filter,
    rows.map(({ n }) => [n.id, n.at, revision(n), kind(n)]),
  ])
  let start = 0
  if (cursor !== undefined) {
    const m = typeof cursor === 'string' && /^([a-f0-9]{64})\.([1-9]\d{0,12})$/.exec(cursor)
    check(
      m && m[1] === version && Number(m[2]) < rows.length && Number(m[2]) % pageSize === 0,
      'The search results changed or the cursor is invalid. Start a fresh search.',
    )
    start = Number(m[2])
  }
  // A decision-only search with one hit can spend the page's text budget
  // on that entire rule. Keep the small excerpt if an exact read is still
  // needed, or if the search may be comparing several candidate rules.
  const wholeLimit = filter === 'decision' ? pageSize * maxExcerpt : maxExcerpt
  const matches = rows.slice(start, start + pageSize).map(({ n, start }) => {
    if (rows.length === 1 && n.decision === true && n.text.length <= wholeLimit)
      return excerpt(n, 0, wholeLimit, entries)
    return excerpt(n, start, maxExcerpt, entries)
  })
  const end = start + matches.length
  const value = { matches, ...(end < rows.length && { next: version + '.' + end }) }
  return { value, entries }
}

// A peer delivery may refer to someone else's task. Link only the
// receiving worker's own live attempt, including a resumed assignment.
function lookupOwner(c, p, w, run) {
  if (
    !run?.task ||
    run !== w.run ||
    run.stop ||
    run.finishing ||
    run.planning ||
    !validId(w.codex) ||
    !belongsTo(c.client, w.codex, accountId(w)) ||
    !Array.isArray(c.projects) ||
    c.projects.filter((project) => project?.id === p.id).length !== 1 ||
    !c.projects.includes(p) ||
    c.projects.some(
      (project) =>
        !Array.isArray(project?.workers) ||
        project.workers.some((other) => other !== w && other?.codex === w.codex),
    )
  )
    return
  const match = ownedAttempt(p, { task: run.task, attempt: run.key, turn: run.turn, worker: w.id })
  if (!match) return
  const { task, worker, attempt } = match
  if (
    worker !== w ||
    task.worker !== w.id ||
    !['working', 'blocked'].includes(task.status) ||
    attempt !== task.attempts.at(-1) ||
    attempt.status !== 'working' ||
    attempt.endedAt != null
  )
    return
  return { task: task.id, attempt: attempt.id, turn: attempt.turn, accountId: accountId(attempt) }
}

export function recordLookup(c, p, w, { value, entries }, run) {
  const owner = lookupOwner(c, p, w, run)
  const title = value.entry
    ? 'Read a project brief entry'
    : 'Searched the project brief · ' + entries.length + (entries.length === 1 ? ' match' : ' matches')
  const detail = entries
    .map((n) => (n.kind === 'decision' ? 'Decision' : 'Finding') + ' v' + n.revision + ' · ' + n.id)
    .join('\n')
  c.observe(p, {
    id: randomUUID(),
    at: Date.now(),
    worker: w.id,
    kind: 'lookup',
    text: title,
    ref: entries.length === 1 ? entries[0].id : undefined,
    detail: detail || undefined,
    lookup: { project: p.id, entries },
    ...(owner && { lookupOwner: owner }),
  })
}
