import { randomUUID } from 'node:crypto'
import { assignmentVersion } from '../assignment-version.mjs'
import { newTask } from '../assignments.mjs'
import { checkCheckout } from '../checks/checkout.mjs'
import { missionVersion } from '../missions/authority.mjs'
import { writeQueue } from '../queue-write.mjs'
import { requestDigest } from '../request-digest.mjs'
import { stageTaskCeiling } from '../usage/ceiling.mjs'
import { check } from '../validation.mjs'
import { reservationCheckout, uniqueWorker } from '../worker-location.mjs'
import { githubRef } from './ref.mjs'
import { failedIdentities, trackedInstructions, trackedRepairClaimed } from './tracked-repairs.mjs'

const stale =
  'The PR, failing checks, owner or checkout changed. Refresh the PR and discard a stale draft before saving a new one.'
const claimed = 'A repair draft, CI watch or repair task already covers this PR head.'
const ref = ({ repo, number }) => githubRef({ repo, kind: 'pr', number })
const matching = (p, id) => {
  const matches = p.trackedRepairs?.filter((row) => row.id === id)
  return check(matches?.length === 1 && matches[0], stale)
}

function available(c, source, existing) {
  const { repo, number, oid } = source
  for (const p of c.projects) {
    check(
      !p.issues.some(
        (i) =>
          i.ci?.repo?.toLowerCase() === repo.toLowerCase() &&
          i.ci.number === number &&
          i.acceptance?.revision === oid &&
          (i.ci.state === 'watching' || i.ci.task),
      ),
      claimed,
    )
    const rows = existing ? { trackedRepairs: p.trackedRepairs?.filter((r) => r !== existing) } : p
    check(!trackedRepairClaimed(rows, repo, number, oid), claimed)
  }
}

function owner(c, p, row) {
  const w = uniqueWorker(p, row.owner)
  check(
    !p.demo &&
      c.projects.includes(p) &&
      !c.runtimeWrites.hold(p) &&
      w &&
      !w.archived &&
      !w.lead &&
      (w.provider ?? 'codex') === 'codex' &&
      row.profile === missionVersion(p, w, c.modelCatalog()),
    stale,
  )
  return w
}

async function inspect(c, p, row) {
  const w = owner(c, p, row)
  const cwd = reservationCheckout(p, w)
  const { item, repo } = await c.readers.get('githubDetail')(p, {
    type: 'githubDetail',
    ...ref(row),
    trackedRepair: true,
  })
  const ids = failedIdentities(item)
  check(
    ids &&
      item.oid === row.oid &&
      item.number === row.number &&
      repo.toLowerCase() === row.repo.toLowerCase() &&
      requestDigest(ids) === row.event,
    stale,
  )
  const checkout = await checkCheckout(p.cwd, cwd)
  check(
    checkout.revision === row.oid &&
      owner(c, p, row) === w &&
      (!row.identity ||
        (checkout.identity === row.identity && checkout.branch === row.branch && checkout.cwd === row.cwd)),
    stale,
  )
  return { checkout, count: ids.length }
}

function store(c, p, a, next, message, worker) {
  return writeQueue(c, p, a, (draft, log, onCommit) => {
    const id = next(draft, onCommit)
    onCommit(() => {
      p.trackedRepairs = draft.trackedRepairs
    })
    log(worker, 'task', message, a.type === 'launchTrackedRepair' ? id : undefined)
    return id
  })
}

export async function saveTrackedRepair(c, p, a) {
  const { repo, number } = ref(a)
  check(
    typeof a.oid === 'string' &&
      /^[a-f0-9]{40}$/.test(a.oid) &&
      Array.isArray(a.failed) &&
      a.failed.length > 0 &&
      a.failed.length <= 20 &&
      a.failed.every((id) => typeof id === 'string' && id.length <= 128),
    stale,
  )
  const row = {
    id: randomUUID(),
    repo,
    number,
    oid: a.oid,
    event: requestDigest([...a.failed].sort()),
    owner: a.owner,
    profile: a.profile,
    at: Date.now(),
  }
  available(c, row)
  const { checkout, count } = await inspect(c, p, row)
  const w = owner(c, p, row)
  return store(
    c,
    p,
    a,
    (draft) => {
      available(c, row)
      draft.trackedRepairs = [
        ...(p.trackedRepairs ?? []),
        { ...row, ...checkout, count, account: w.accountId || 'default' },
      ]
      return row.id
    },
    'Saved a repair draft for PR #' + number,
    row.owner,
  )
}

export function discardTrackedRepair(c, p, a) {
  const row = matching(p, a.draft)
  check(!row.task, claimed)
  return store(
    c,
    p,
    a,
    (draft) => {
      draft.trackedRepairs = p.trackedRepairs.filter((r) => r !== row)
      return row.id
    },
    'Discarded repair draft for PR #' + row.number,
    row.owner,
  )
}

export async function launchTrackedRepair(c, p, a) {
  const row = matching(p, a.draft)
  check(!row.task && row.profile === a.profile && row.event === a.event, stale)
  await inspect(c, p, row)
  const worker = owner(c, p, row)
  const task = store(
    c,
    p,
    a,
    (draft, onCommit) => {
      check(matching(p, row.id) === row && !p.paused && !worker.queuePaused, stale)
      available(c, row, row)
      const request = {
        type: 'task',
        key: randomUUID(),
        worker: worker.id,
        review: true,
        turnCeiling: 1,
        github: ref(row),
        expectedGitHub: a.expectedGitHub,
        ...trackedInstructions(row.number, row.oid),
      }
      const t = newTask(draft, worker, request)
      t.delegation = { mode: 'off' }
      t.completionUpdate = { mode: 'off' }
      t.trackedRepair = row.id
      draft.tasks.push(t)
      stageTaskCeiling(draft, t, request)
      draft.trackedRepairs = p.trackedRepairs.map((r) =>
        r === row ? { ...row, task: t.id, version: assignmentVersion(t) } : r,
      )
      onCommit(() => {
        p.tasks.push(t)
        p.usage = draft.usage
      })
      return t.id
    },
    'Queued one reviewed repair for PR #' + row.number,
    worker.id,
  )
  c.pump(p)
  return task
}

// A queue pause, unrelated assignment or restart can separate the launch
// approval and the actual provider submission. Read GitHub again before charging.
export async function verifyTrackedRepair(c, p, t) {
  const row = matching(p, t.trackedRepair)
  await inspect(c, p, row)
  available(c, row, row)
  check(
    matching(p, row.id) === row &&
      row.task === t.id &&
      row.owner === t.worker &&
      assignmentVersion(t) === row.version &&
      p.tasks.includes(t),
    stale,
  )
}
