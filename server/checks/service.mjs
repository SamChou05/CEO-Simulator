import { randomUUID } from 'node:crypto'
import { reservationCheckout } from '../worker-location.mjs'
import { actionCatalog } from '../terminal/actions.mjs'
import { checkCheckout } from './checkout.mjs'
import { runCheck } from './runner.mjs'
import { checkPending, latestCheck, passingCheck, pendingReportChecks } from './requirements.mjs'

const invalid = 'This review is out of date. Review the task and commands again.'
const same = (a, b) => ['identity', 'cwd', 'branch', 'revision'].every((k) => a[k] && a[k] === b[k])
const target = (p, id) => p.tasks.find((t) => t.id === id)
const generation = (t) => JSON.stringify([t.worker, t.checkGeneration, t.decisionRefs, latestCheck(t)?.id])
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
    return this.jobs.has(cwd)
  }

  scope(p, t) {
    if (
      this.closing ||
      p.demo ||
      !p.cwd ||
      !t?.requireCheck ||
      !t.checkGeneration ||
      target(p, t.id) !== t ||
      (t.checkRuns !== undefined && !Array.isArray(t.checkRuns)) ||
      t.status !== 'waiting' ||
      checkPending(t)
    )
      throw new Error('Choose a task waiting for a project check.')
    if (t.checkAfterDelegation && pendingReportChecks(p).has(t.id))
      throw new Error('Wait for delegated results before reviewing the project check.')
    const w = p.workers.find((x) => x.id === t.worker && !x.archived)
    const cwd = w && reservationCheckout(p, w)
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
    return cwd
  }

  async preview(p, a) {
    const t = target(p, a.task)
    const cwd = this.scope(p, t)
    const version = generation(t)
    const { data, state } = await inspect(p, cwd)
    if (this.scope(p, t) !== cwd || version !== generation(t)) throw new Error(invalid)
    const review = randomUUID()
    if (this.reviews.size >= 100) this.reviews.delete(this.reviews.keys().next().value)
    this.reviews.set(review, {
      project: p.id,
      task: t.id,
      worker: t.worker,
      version,
      state,
      expires: Date.now() + 300000,
      fingerprints: data.actions.map((x) => x.fingerprint),
    })
    return { review, worker: t.worker, cwd, branch: state.branch, revision: state.revision, ...data }
  }

  async start(p, a) {
    const review = this.reviews.get(a.review)
    const t = target(p, a.task)
    if (
      !t ||
      !review ||
      review.project !== p.id ||
      review.task !== t.id ||
      review.worker !== t.worker ||
      review.version !== generation(t) ||
      !review.fingerprints.includes(a.fingerprint)
    )
      throw new Error(invalid)
    this.reviews.delete(a.review)
    const cwd = this.scope(p, t)
    const { data: catalog, state } = await inspect(p, cwd)
    const action = catalog.actions.find((x) => x.fingerprint === a.fingerprint)
    if (!action) throw new Error('The command changed. Review the available checks again.')
    if (
      this.scope(p, t) !== cwd ||
      review.version !== generation(t) ||
      review.expires < Date.now() ||
      !same(state, review.state)
    )
      throw new Error(invalid)
    const row = {
      id: randomUUID(),
      worker: t.worker,
      ...state,
      generation: t.checkGeneration,
      source: action.source,
      name: action.name,
      fingerprint: action.fingerprint,
      status: 'running',
      startedAt: Date.now(),
    }
    const job = { row, controller: new AbortController() }
    this.jobs.set(cwd, job)
    t.checkRuns ??= []
    t.checkRuns.push(row)
    delete t.checkReason
    try {
      this.coordinator.log(p, t.worker, 'task', 'Started check “' + row.name + '”', t.id)
    } catch (error) {
      this.jobs.delete(cwd)
      t.checkRuns.pop()
      t.checkReason = 'Could not record the check. Review it again.'
      throw error
    }
    job.done = this.execute(p, t, job, action, generation(t))
      .catch(() => {
        // Do not release work from an uncommitted success.
        row.status = 'interrupted'
        row.reason = t.checkReason = 'Could not save the check result. Inspect the checkout.'
        t.status = 'waiting'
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
      const worker = p.workers.find((w) => w.id === row.worker && !w.archived)
      return (
        target(p, t.id) === t &&
        !!worker &&
        reservationCheckout(p, worker) === row.cwd &&
        t.status === 'waiting' &&
        t.requireCheck === true &&
        latestCheck(t) === row &&
        generation(t) === version &&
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
    if (row.status !== 'passed')
      t.checkReason = row.reason || 'The check did not pass. Review it before trying again.'
    this.coordinator.log(p, row.worker, 'task', 'Check “' + row.name + '” · ' + row.status, t.id, row.reason)
  }

  stop(p, a) {
    const t = target(p, a.task)
    const row = latestCheck(t)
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
    await Promise.allSettled(pending.map((job) => job.done))
  }
}
