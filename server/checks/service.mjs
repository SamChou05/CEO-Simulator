import { randomUUID } from 'node:crypto'
import { reservationCheckout } from '../worker-location.mjs'
import { actionCatalog } from '../terminal/actions.mjs'
import { checkCheckout } from './checkout.mjs'
import { checkFinalRevision, checkRepairRevision, finalPass, finalTarget } from './final.mjs'
import { runCheck } from './runner.mjs'
import { checkPending, latestCheck, passingCheck, pendingReportChecks } from './requirements.mjs'

const invalid = 'This review is out of date. Review the task and commands again.'
const same = (a, b) => ['identity', 'cwd', 'branch', 'revision'].every((k) => a[k] && a[k] === b[k])
const target = (p, id) => p.tasks.find((t) => t.id === id)
function subject(p, t, ref) {
  if (ref.finalReview !== undefined || ref.finalAttempt !== undefined) return finalTarget(p, t, ref)
  return { record: t, generation: t?.checkGeneration }
}
const versionOf = ({ record, generation }) =>
  JSON.stringify([record.worker, generation, record.decisionRefs, latestCheck(record)?.id])
const sameAction = (row, action) =>
  row.source === action.source && row.name === action.name && row.fingerprint === action.fingerprint
async function inspect(p, cwd) {
  const state = await checkCheckout(p.cwd, cwd)
  const data = await actionCatalog(cwd, { checksOnly: true })
  return { state, data }
}

// A preview only stores the identities and fingerprints offered for review.
// Command text comes from the checkout on each read and never from the client.
export class TaskChecks {
  reviews = new Map()
  jobs = new Map()
  closing = false

  constructor(coordinator, { terminalBusy = () => false } = {}) {
    this.coordinator = coordinator
    this.terminalBusy = terminalBusy
  }

  busy(cwd) {
    return this.jobs.has(cwd) || !!this.coordinator.integrations?.writes.has(cwd)
  }

  scope(p, t, ref) {
    const binding = subject(p, t, ref)
    const { record } = binding
    if (
      this.closing ||
      p.demo ||
      !p.cwd ||
      !t ||
      (record === t && (!t.requireCheck || !t.checkGeneration || t.status !== 'waiting')) ||
      target(p, t.id) !== t ||
      (record.checkRuns !== undefined && !Array.isArray(record.checkRuns)) ||
      checkPending(record)
    )
      throw new Error('Choose a task waiting for a project check.')
    if (record === t && t.checkAfterDelegation && pendingReportChecks(p).has(t.id))
      throw new Error('Wait for delegated results before reviewing the project check.')
    const w = p.workers.find((x) => x.id === t.worker && !x.archived)
    const cwd = w && (binding.codeCheckout || reservationCheckout(p, w))
    if (!cwd) throw new Error('The check needs an active agent with a checkout.')
    if (
      this.busy(cwd) ||
      this.coordinator.projects.some((x) =>
        x.workers.some((worker) => worker.run && reservationCheckout(x, worker) === cwd),
      )
    )
      throw new Error('Wait for active turns and checks in this checkout to finish.')
    if (this.terminalBusy(cwd))
      throw new Error('Stop active terminals in this checkout before running a check.')
    return { ...binding, cwd, version: versionOf(binding) }
  }

  async preview(p, a) {
    const t = target(p, a.task)
    const binding = this.scope(p, t, a)
    const { cwd, version } = binding
    const { data, state } = await inspect(p, cwd)
    const current = this.scope(p, t, a)
    if (current.cwd !== cwd || current.version !== version) throw new Error(invalid)
    checkFinalRevision(current, state)
    if (binding.finalReview && t.ciRepair) {
      data.actions = data.actions.filter((action) => action.fingerprint === t.ciRepair.fingerprint)
      if (!data.actions.length) throw new Error('The approved CI repair command changed or was removed.')
    }
    const final = binding.finalReview
      ? { finalReview: binding.finalReview, finalAttempt: binding.finalAttempt }
      : {}
    const review = randomUUID()
    if (this.reviews.size >= 100) this.reviews.delete(this.reviews.keys().next().value)
    this.reviews.set(review, {
      project: p.id,
      task: t.id,
      worker: t.worker,
      version,
      state,
      ...final,
      expires: Date.now() + 300000,
      fingerprints: data.actions.map((x) => x.fingerprint),
    })
    return {
      review,
      worker: t.worker,
      cwd,
      branch: state.branch,
      revision: state.revision,
      ...final,
      ...data,
    }
  }

  async start(p, a, permit) {
    const review = this.reviews.get(a.review)
    const t = target(p, a.task)
    if (
      !t ||
      !review ||
      review.project !== p.id ||
      review.task !== t.id ||
      review.worker !== t.worker ||
      review.finalReview !== a.finalReview ||
      (a.finalAttempt !== undefined && a.finalAttempt !== review.finalAttempt) ||
      review.version !== versionOf(subject(p, t, review)) ||
      !review.fingerprints.includes(a.fingerprint)
    )
      throw new Error(invalid)
    this.reviews.delete(a.review)
    const { cwd } = this.scope(p, t, review)
    const { data: catalog, state } = await inspect(p, cwd)
    const action = catalog.actions.find((x) => x.fingerprint === a.fingerprint)
    if (!action) throw new Error('The command changed. Review the available checks again.')
    if (review.finalReview && t.ciRepair) {
      if (a.fingerprint !== t.ciRepair.fingerprint) throw new Error('Choose the approved CI repair check.')
      await checkRepairRevision(t, state)
    }
    if (permit && !permit()) throw new Error(invalid)
    const binding = this.scope(p, t, review)
    const { record, generation, finalReview, finalAttempt } = binding
    if (
      binding.cwd !== cwd ||
      review.version !== binding.version ||
      review.expires < Date.now() ||
      !same(state, review.state)
    )
      throw new Error(invalid)
    const row = {
      id: randomUUID(),
      worker: t.worker,
      ...state,
      generation,
      ...(finalReview && { finalReview, finalAttempt }),
      source: action.source,
      name: action.name,
      fingerprint: action.fingerprint,
      status: 'running',
      startedAt: Date.now(),
    }
    const job = { row, controller: new AbortController() }
    this.jobs.set(cwd, job)
    record.checkRuns ??= []
    record.checkRuns.push(row)
    if (!finalReview) delete t.checkReason
    try {
      const label = finalReview ? 'Started final check' : 'Started check'
      this.coordinator.log(p, t.worker, 'task', label + ' “' + row.name + '”', t.id)
    } catch (error) {
      this.jobs.delete(cwd)
      record.checkRuns.pop()
      if (!finalReview) t.checkReason = 'Could not record the check. Review it again.'
      throw error
    }
    job.done = this.execute(p, t, job, action, versionOf(binding))
      .catch(() => {
        // Do not release work from an uncommitted success.
        row.status = 'interrupted'
        row.reason = 'Could not save the check result. Inspect the checkout.'
        if (!finalReview) {
          t.checkReason = row.reason
          t.status = 'waiting'
        }
      })
      .finally(() => {
        this.jobs.delete(cwd)
        if (!this.closing) this.coordinator.pumpAll()
      })
    return row.id
  }

  async execute(p, t, { row, controller }, action, version) {
    const stillCurrent = async () => {
      const { state, data } = await inspect(p, row.cwd)
      if (row.finalReview && t.ciRepair) await checkRepairRevision(t, state)
      const worker = p.workers.find((w) => w.id === row.worker && !w.archived)
      const binding = subject(p, t, row)
      return (
        target(p, t.id) === t &&
        !!worker &&
        (binding.codeCheckout || reservationCheckout(p, worker)) === row.cwd &&
        (binding.record !== t || (t.status === 'waiting' && t.requireCheck === true)) &&
        latestCheck(binding.record) === row &&
        versionOf(binding) === version &&
        same(row, state) &&
        data.actions.some((a) => sameAction(row, a))
      )
    }
    // The runner creates a temporary HOME asynchronously. Revalidate after
    // setup so a replacement checkout cannot use approval from the old one.
    const result = await runCheck({
      cwd: row.cwd,
      action,
      signal: controller.signal,
      beforeLaunch: stillCurrent,
    })
    if (result.status === 'passed') {
      try {
        if (!(await stillCurrent()))
          throw new Error('The assignment, checkout or command changed while checking.')
      } catch (error) {
        result.status = 'stale'
        result.reason = error.message
      }
    }
    if (controller.signal.aborted) Object.assign(result, { status: 'cancelled', reason: 'Check cancelled.' })
    Object.assign(row, result, { endedAt: Date.now() })
    if (!row.finalReview && row.status !== 'passed')
      t.checkReason = row.reason || 'The check did not pass. Review it before trying again.'
    const label = row.finalReview ? 'Final check' : 'Check'
    this.coordinator.log(
      p,
      row.worker,
      'task',
      label + ' “' + row.name + '” · ' + row.status,
      t.id,
      row.reason,
    )
  }

  stop(p, a) {
    const t = target(p, a.task)
    const record =
      a.finalReview === undefined
        ? t
        : p.issues.find((i) => i.kind === 'review' && i.id === a.finalReview && i.task === t?.id)
    const row = latestCheck(record)
    const job = row && this.jobs.get(row.cwd)
    if (!job || row.id !== a.run || job.row !== row || row.status !== 'running')
      throw new Error('This check is no longer running.')
    job.controller.abort()
    return row.id
  }

  // Read-only identity check shared by dispatch and a reviewed repair.
  async matches(p, row) {
    const { data, state } = await inspect(p, row.cwd)
    if (same(row, state) && data.actions.some((x) => sameAction(row, x))) return state
  }

  // An approval refers to the last run the developer saw. Recheck the
  // checkout, command and open review at acceptance, including after restart.
  async verifyFinal(p, issue, id, accept) {
    const t = target(p, issue.task)
    const ref = { finalReview: issue.id, finalAttempt: latestCheck(issue)?.finalAttempt }
    const current = () => finalPass(p, this.scope(p, t, ref), id)
    const row = current()
    if (!(await this.matches(p, row)) || current() !== row)
      throw new Error('The checkout or final check changed. Review the result and run the check again.')
    return accept(row)
  }

  // Re-read last, after binding and code verification have yielded. The
  // caller rechecks turn ownership synchronously before charging any usage.
  async verify(p, t, cwd) {
    const row = passingCheck(p, t)
    if (!row || row.cwd !== cwd) return { reason: invalid }
    try {
      const current = await this.matches(p, row)
      if (!current || target(p, t.id) !== t || passingCheck(p, t) !== row)
        return { reason: 'The checkout or command changed after the check. Run it again.' }
      return { id: row.id, revision: current.revision }
    } catch (error) {
      return { reason: error.message }
    }
  }

  async close() {
    this.closing = true
    const pending = [...this.jobs.values()]
    for (const job of pending) job.controller.abort()
    await Promise.allSettled([
      ...pending.map((job) => job.done),
      ...(this.coordinator.integrations?.writes.values() ?? []),
    ])
  }
}
