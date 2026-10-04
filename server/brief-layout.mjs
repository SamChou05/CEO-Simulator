import { createHash } from 'node:crypto'
import { accountId } from './accounts/routing.mjs'
import { completedAttempt, identifier } from './attempt-evidence.mjs'
import { bytesPerPart, contextGroupId } from './context-entries.mjs'

export const minimumTeamBriefBytes = 1536

const digest = (text) => createHash('sha256').update(text).digest('hex')

function index(rows) {
  const map = new Map()
  for (const row of rows) {
    if (identifier(row?.id)) map.set(row.id, map.has(row.id) ? undefined : row)
  }
  return map
}

function delegated(parent, child, workers) {
  const origin = child?.delegationOrigin
  return (
    parent &&
    child?.delegatedByLead === true &&
    child.parent === parent.id &&
    origin &&
    origin.from === parent.worker &&
    origin.to === child.worker &&
    !origin.reassigned &&
    parent.worker !== child.worker &&
    workers.get(parent.worker) &&
    !!workers.get(child.worker)
  )
}

// Keep only IDs between starts. Re-resolve the preceding review and require
// a receipt from an automatic child, even if manual siblings also reported.
function collected(p, w, previous, tasks, workers) {
  const parent = tasks.get(previous.task)
  const last = Array.isArray(parent?.attempts) && parent.attempts.at(-1)
  if (
    parent?.worker !== w.id ||
    parent.status !== 'completed' ||
    !Array.isArray(parent.deps) ||
    last?.id !== previous.attempt ||
    accountId(last) !== accountId(w) ||
    !Array.isArray(last.delegatedReports) ||
    !completedAttempt(p, { task: parent.id, worker: w.id, attempt: last.id, turn: last.turn })
  )
    return false
  const deps = new Set(parent.deps)
  const reports = last.delegatedReports
  if (new Set(reports.map((r) => r?.task)).size !== reports.length) return false
  return reports.some((ref) => {
    const child = tasks.get(ref?.task)
    const source = Array.isArray(child?.attempts) && child.attempts.at(-1)
    return (
      deps.has(child?.id) &&
      delegated(parent, child, workers) &&
      child.status === 'completed' &&
      child.worker === ref.worker &&
      identifier(ref.attempt) &&
      source?.id === ref.attempt &&
      source.worker === ref.worker &&
      source.status === 'completed' &&
      accountId(source) === accountId(workers.get(ref.worker))
    )
  })
}

// Medium proposals are dispatch-only. Wait for two confirmed observations
// of this exact brief and a changing body before paying for a separate group.
export function briefLayoutForTurn(p, w, t, instructions, version = 0, previous) {
  const bytes = instructions?.shared && Buffer.byteLength(instructions.shared)
  if (!bytes || instructions.assignment || instructions.workerInstructions || bytes >= bytesPerPart)
    return { instructions }
  const inline = () => ({ instructions: instructions.inline() })
  const run = w.run
  const attempt = Array.isArray(t?.attempts) && t.attempts.at(-1)
  const account = accountId(w)
  if (
    bytes < minimumTeamBriefBytes ||
    ![p.id, w.id, w.codex, account, t?.id, run?.key].every(identifier) ||
    !Number.isSafeInteger(version) ||
    version < 0 ||
    !Array.isArray(t.deps) ||
    t.worker !== w.id ||
    run.task !== t.id ||
    attempt?.id !== run.key ||
    t.attempts.some((a) => a !== attempt && a?.id === run.key) ||
    attempt.worker !== w.id ||
    attempt.status !== 'working' ||
    accountId(attempt) !== account
  )
    return inline()

  const tasks = index(p.tasks)
  const workers = index(p.workers)
  if (tasks.get(t.id) !== t || workers.get(w.id) !== w) return inline()
  const child = t.parent != null
  if (child && !delegated(tasks.get(t.parent), t, workers)) return inline()
  const deps = t.deps.map((id) => tasks.get(id))
  if (deps.includes(undefined) || new Set(deps).size !== deps.length) return inline()
  const review = !child && deps.some((c) => delegated(t, c, workers))
  if (!review && deps.some((c) => c.parent === t.id)) return inline()
  const brief = digest(instructions.shared)
  const body = digest(instructions.body)
  const scope = digest(JSON.stringify([p.id, w.id, account, w.codex, version, child, brief]))
  const repeated = previous?.scope === scope && previous.attempt !== run.key
  const carry =
    !child &&
    !review &&
    repeated &&
    previous.active &&
    previous.review &&
    previous.task !== t.id &&
    collected(p, w, previous, tasks, workers)
  const active =
    repeated &&
    (child || review || carry) &&
    (previous.active || (previous.repeated && previous.body !== body))
  const hint = Object.freeze({
    scope,
    brief,
    body,
    version,
    repeated,
    active,
    review,
    worker: w.id,
    task: t.id,
    attempt: run.key,
  })
  return { instructions: active ? instructions : instructions.inline(), hint }
}

// An entry or marker limit may have restored the inline layout. Never
// carry a split which didn't actually reach this turn.
export function confirmedBriefLayout(hint, additionalContext) {
  if (!hint || additionalContext?.relayActive?.kind !== 'application') return
  let marker
  try {
    marker = JSON.parse(additionalContext.relayActive.value)
  } catch {
    return
  }
  if (
    marker?.attempt !== hint.attempt ||
    marker.worker !== hint.worker ||
    marker.task !== hint.task ||
    !marker.groups?.relayBody
  )
    return
  const group = marker.groups.relayBrief
  if (!hint.active) return group ? undefined : hint
  const id = contextGroupId('relayBrief', hint.brief, hint.version)
  const part = additionalContext[id + 'p000']
  if (
    group?.id === id &&
    group.parts === 1 &&
    part?.kind === 'application' &&
    typeof part.value === 'string' &&
    digest(part.value) === hint.brief
  )
    return hint
}
