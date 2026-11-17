import { randomUUID } from 'node:crypto'
import { assignmentVersion } from './assignment-version.mjs'
import { checkPending, latestCheck, setCheckRequirement } from './checks/requirements.mjs'
import { confirm, inspectIntegration, updateCheckout } from './integration-git.mjs'
import { commitMerge } from './integration-merge.mjs'
import { requirement } from './integration-review.mjs'
import { writeQueue } from './queue-write.mjs'
import { requestDigest } from './request-digest.mjs'
import { reservationCheckout, uniqueWorker } from './worker-location.mjs'

const stale = 'The integration review is out of date. Refresh code prerequisites and preview again.'
const exact = (a, fields) =>
  Object.keys(a).every((k) => ['key', 'project', 'type', 'task', ...fields].includes(k))
const task = (p, id) => p.tasks.find((t) => t.id === id)

function select(c, p, request) {
  const { producer, attempt } = request
  const receiver = task(p, request.task)
  const from = task(p, producer)
  if (
    p.demo ||
    !p.cwd ||
    p.id !== request.project ||
    !c.projects.includes(p) ||
    c.runtimeWrites.hold(p) ||
    c.checks.closing ||
    !from ||
    !receiver ||
    !producer ||
    !attempt ||
    receiver.status !== 'waiting' ||
    !receiver.deps?.includes(producer) ||
    !receiver.codeDeps?.includes(producer) ||
    receiver.moveCommit ||
    checkPending(receiver) ||
    new Set(p.tasks.map((t) => t.id)).size !== p.tasks.length
  )
    throw new Error(stale)
  const evidence = requirement(from, producer)
  const source = uniqueWorker(p, from.worker)
  const target = uniqueWorker(p, receiver.worker)
  if (
    evidence.error ||
    evidence.row.attempt !== attempt ||
    evidence.row.revision !== request.sourceRevision ||
    from.attempts.filter((a) => a.id === attempt).length !== 1 ||
    [source, target].some((w) => !w || w.archived || c.archiving.has(w))
  )
    throw new Error(stale)
  const sourceCwd = reservationCheckout(p, source)
  const targetCwd = reservationCheckout(p, target)
  if (!sourceCwd || !targetCwd || sourceCwd !== evidence.source[0] || sourceCwd === targetCwd)
    throw new Error('Choose a completed result from a different, active project checkout.')
  const paths = [sourceCwd, targetCwd]
  if (
    paths.some((cwd) => c.checks.busy(cwd) || c.checks.terminalBusy(cwd)) ||
    c.projects.some((x) => x.workers.some((w) => w.run && paths.includes(reservationCheckout(x, w))))
  )
    throw new Error('Wait for turns, checks and terminals in both checkouts to finish.')
  return {
    request,
    root: p.cwd,
    sourceCwd,
    targetCwd,
    requirement: evidence,
    versions: [assignmentVersion(from), assignmentVersion(receiver), latestCheck(receiver)?.id],
  }
}

export class Integrations {
  reviews = new Map()
  writes = new Map()
  active = 0

  constructor(coordinator) {
    this.coordinator = coordinator
  }

  async inspect(p, request, resolutions, publish = false) {
    if (this.active >= 3) throw new Error('Other integration previews are running. Try again shortly.')
    const scope = select(this.coordinator, p, request)
    this.active++
    try {
      const plan = await inspectIntegration(scope, resolutions, publish)
      const { source, target, result } = plan
      const digest = requestDigest([scope, source, target, result])
      if (requestDigest(select(this.coordinator, p, request)) !== requestDigest(scope)) throw new Error(stale)
      return { plan, digest }
    } finally {
      this.active--
    }
  }

  async preview(p, a) {
    if (
      !exact(a, [
        'producer',
        'attempt',
        'sourceRevision',
        'revision',
        'branch',
        'conflictReview',
        'resolutions',
      ])
    )
      throw new Error(stale)
    const {
      task,
      project,
      producer,
      attempt,
      sourceRevision,
      revision,
      branch,
      conflictReview,
      resolutions,
    } = a
    const request = { task, project, producer, attempt, sourceRevision, revision, branch }
    if (resolutions !== undefined || conflictReview !== undefined) {
      const conflict = this.reviews.get(conflictReview)
      if (
        !conflict?.conflicts ||
        !Array.isArray(resolutions) ||
        Date.now() >= conflict.expires ||
        requestDigest(request) !== requestDigest(conflict.request) ||
        (await this.inspect(p, request)).digest !== conflict.digest
      )
        throw new Error(stale)
    }
    const { plan, digest } = await this.inspect(p, request, resolutions)
    const conflicts = !!plan.result.conflicts
    if (plan.result.reason && !conflicts) return plan.result
    const review = randomUUID()
    while (this.reviews.size >= 50) this.reviews.delete(this.reviews.keys().next().value)
    this.reviews.set(review, { digest, request, conflicts, resolutions, expires: Date.now() + 300000 })
    // Manually edited text exists only in this temporary review, even
    // when the user closes the browser without approving or cancelling.
    if (resolutions) setTimeout(() => this.reviews.delete(review), 300000).unref()
    return { ...plan.result, ...(conflicts ? { conflictReview: review } : { review }) }
  }

  async apply(p, a) {
    const c = this.coordinator
    const saved = this.reviews.get(a.review)
    if (
      !saved ||
      saved.conflicts ||
      !exact(a, ['review']) ||
      saved.request.task !== a.task ||
      saved.request.project !== p.id ||
      Date.now() >= saved.expires
    )
      throw new Error(stale)
    this.reviews.delete(a.review)
    const { plan, digest } = await this.inspect(p, saved.request, saved.resolutions, true)
    if (digest !== saved.digest || plan.result.reason || Date.now() >= saved.expires) throw new Error(stale)
    const { source, target, result } = plan
    const merge = !!result.tree
    const pending = Promise.withResolvers()
    for (const entry of [source, target]) this.writes.set(entry.cwd, pending.promise)
    try {
      // The queue guard must be durable before touching the checkout. If Git or
      // the final save fails, dispatch still requires fresh evidence on restart.
      const generation = writeQueue(c, p, {}, (draft, log) => {
        const t = task(draft, a.task)
        setCheckRequirement(draft, t, true)
        log(
          t.worker,
          'task',
          (merge ? 'Approved local merge from ' : 'Approved local fast-forward from ') +
            target.revision.slice(0, 12) +
            ' to ' +
            source.revision.slice(0, 12),
          t.id,
        )
        return t.checkGeneration
      })
      try {
        const revision = merge ? await commitMerge(plan) : source.revision
        await updateCheckout(plan, revision)
        await confirm(p.cwd, [source, { ...target, revision }])
        return writeQueue(c, p, a, (draft, log) => {
          const t = task(draft, a.task)
          if (t.checkGeneration !== generation || !t.requireCheck || t.status !== 'waiting')
            throw new Error(stale)
          delete t.waitReason
          if (merge) {
            t.integration = {
              task: t.id,
              worker: t.worker,
              generation,
              producer: saved.request.producer,
              attempt: saved.request.attempt,
              base: result.base,
              source: source.revision,
              identity: target.identity,
              branch: target.branch,
              parent: target.revision,
              revision,
            }
          } else delete t.integration
          log(
            t.worker,
            'task',
            (merge ? 'Merged into ' : 'Fast-forwarded ') +
              target.branch +
              '. Run a fresh check before starting.',
            t.id,
            source.branch + ' at ' + source.revision + (merge ? ' → ' + revision : ''),
          )
          return { task: t.id, revision }
        })
      } catch {
        throw new Error(
          merge
            ? 'Could not confirm the merge. Check your Git author settings and inspect both checkouts before rechecking.'
            : 'Could not confirm the fast-forward. Inspect both checkouts and refresh before rechecking.',
        )
      }
    } finally {
      for (const entry of [source, target]) this.writes.delete(entry.cwd)
      pending.resolve()
      if (!c.checks.closing) c.pumpAll()
    }
  }
}
