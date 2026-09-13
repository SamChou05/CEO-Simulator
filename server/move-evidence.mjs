import { identifier, timestamp } from './attempt-evidence.mjs'
import { checkoutObservation } from './move-source.mjs'

/** @typedef {{kind:'before'|'after'|'check', id:string, summary:string}} MoveEvidence */
/** @typedef {MoveEvidence & {review:string}} EvidenceOption */

export const evidenceLimit = 6
const checkStates = new Map([
  ['passed', 'passed'],
  ['failed', 'failed'],
  ['timedOut', 'timed out'],
  ['cancelled', 'cancelled'],
  ['interrupted', 'interrupted'],
  ['stale', 'stale'],
])
const digest = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const stream = (v) => Number.isSafeInteger(v?.bytes) && v.bytes >= 0 && digest(v.digest)
const iso = (at) => new Date(at).toISOString()

// These labels become prompt text. Keep commands, diagnostics, output, file
// paths, branch names and user-controlled IDs out of the summary.
function checkSummary(run, number) {
  const state = checkStates.get(run.status)
  if (
    !state ||
    !['package.json', 'relay.json'].includes(run.source) ||
    typeof run.name !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,79}$/.test(run.name) ||
    !checkoutObservation({ branch: run.branch, revision: run.revision, dirty: false }) ||
    (run.status === 'passed' &&
      (!digest(run.identity) ||
        !digest(run.fingerprint) ||
        !identifier(run.generation) ||
        run.code !== 0 ||
        run.signal ||
        run.reason !== undefined ||
        !stream(run.stdout) ||
        !stream(run.stderr)))
  )
    return
  return ['Check ' + number, run.source + ' / ' + run.name, state, iso(run.endedAt), run.revision].join(' · ')
}

function records(rows, visit) {
  if (!Array.isArray(rows)) return
  const counts = new Map()
  for (const row of rows) counts.set(row?.id, (counts.get(row?.id) ?? 0) + 1)
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]
    if (
      !identifier(row?.id) ||
      counts.get(row.id) !== 1 ||
      !identifier(row.worker) ||
      typeof row.cwd !== 'string' ||
      !row.cwd ||
      !timestamp(row.startedAt) ||
      !timestamp(row.endedAt) ||
      row.endedAt < row.startedAt
    )
      continue
    visit(row, index + 1)
  }
}

/** @returns {EvidenceOption[]} */
export function moveEvidenceOptions(task) {
  const options = []
  records(task.attempts, (run, number) => {
    if (!['completed', 'interrupted', 'failed', 'cancelled'].includes(run.status) || run.planning) return
    for (const kind of ['after', 'before']) {
      const state = checkoutObservation(run[kind])
      if (!state || (kind === 'after' && run.recoveredAt != null)) continue
      const end = kind === 'after'
      options.push({
        kind,
        id: run.id,
        summary: [
          'Attempt ' + number + (end ? ' finish' : ' start'),
          state.dirty ? 'uncommitted changes' : 'clean',
          iso(end ? run.endedAt : run.startedAt),
          state.revision,
        ].join(' · '),
        review: JSON.stringify([
          run.worker,
          run.cwd,
          state.branch,
          run.turn,
          run.status,
          run.startedAt,
          run.endedAt,
        ]),
      })
    }
  })
  records(task.checkRuns, (run, number) => {
    const summary = checkSummary(run, number)
    if (summary)
      options.push({
        kind: 'check',
        id: run.id,
        summary,
        review: JSON.stringify([
          run.worker,
          run.cwd,
          run.branch,
          run.startedAt,
          run.generation,
          run.fingerprint,
          run.identity,
        ]),
      })
  })
  return options
}

// Compare the reviewed source and the exact preview against the current task.
// Persist server-built summaries, never a client-supplied body or checkout details.
export function reviewedMoveEvidence(task, selected) {
  const stale = () =>
    new Error('Continuation evidence changed or is unavailable. Review the selection again.')
  if (!Array.isArray(selected) || !selected.length || selected.length > evidenceLimit) throw stale()
  const options = moveEvidenceOptions(task)
  const seen = new Set()
  return selected.map((item) => {
    const match = options.find((row) => row.kind === item?.kind && row.id === item.id)
    if (
      !match ||
      seen.has(match) ||
      Object.keys(item).length !== 4 ||
      match.summary !== item.summary ||
      match.review !== item.review
    )
      throw stale()
    seen.add(match)
    return { kind: match.kind, id: match.id, summary: match.summary }
  })
}
