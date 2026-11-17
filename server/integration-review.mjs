import { assignmentVersion } from './assignment-version.mjs'
import { checkCheckout } from './checks/checkout.mjs'
import { dispatchBranches } from './git.mjs'
import { checkoutIssue } from './handoff-files.mjs'
import { matchesRequiredCheckout } from './move-checkout-git.mjs'
import { moveDifferences, moveRequirement } from './move-inspection.mjs'
import { checkRequiredRevision, handoffProof, reviewedMerge } from './handoffs.mjs'

const unavailable = 'Restore the registered checkout on a local branch and check its Git state, then refresh.'
const limited = 'Review limit reached. Inspect this prerequisite separately.'
const stale = 'This assignment or its checkout changed during review. Refresh and try again.'
const allowed = new Set(['key', 'type', 'view', 'task', 'project'])
const validId = (id) =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(id)
const invalid = (reason) => ({ status: 'unverifiable', reason })
let active = 0

export function requirement(t, id) {
  const row = { task: id }
  if (!t) return { row, error: 'The required assignment is unavailable. Review its dependencies.' }
  const last = t.attempts?.at(-1)
  if (validId(t.worker)) row.worker = t.worker
  if (t.status !== 'completed' || t.planOnly)
    return { row, error: 'This assignment has no completed code result. Review its status first.' }
  if ((t.attempts?.length || 0) > 128) return { row, error: limited }
  if (last?.worker !== t.worker || !validId(last?.id))
    return { row, error: 'No completed attempt matches the assigned worker. Review run history.' }
  row.attempt = last.id
  const proof = handoffProof(t)
  if (proof.reason) return { row, error: 'The producer ' + proof.detail + ' Review its run history.' }
  return {
    row: { ...row, base: proof.base, revision: proof.revision },
    ref: { ...proof, dep: { id, title: t.title } },
    // Historical source identity is only evidence. Never open its recorded path.
    source: [last.cwd, last.after.branch, last.turn],
  }
}

// Snapshot only the inputs that determine the review. Never retain live objects
// across Git reads. Repeat the selection before returning any of its results.
function select(p, a) {
  if (!p?.cwd || p.demo || !validId(p.id) || p.id !== a.project)
    throw new Error('Choose a local Git project.')
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  const anchor = tasks.get(a.task)
  if (!anchor || tasks.size !== p.tasks.length || workers.size !== p.workers.length)
    throw new Error('Choose an assignment in this project.')
  const requirements = a.view === 'requirements'
  if (
    requirements
      ? anchor.status !== 'waiting' || (!anchor.codeDeps?.length && !anchor.moveCommit)
      : anchor.status !== 'completed' || anchor.planOnly
  )
    throw new Error('Choose a waiting assignment with code prerequisites or a completed producer.')
  const ids = requirements ? [...new Set(anchor.codeDeps)] : [anchor.id]
  const receiving = requirements
    ? [anchor]
    : p.tasks.filter((t) => ['waiting', 'queued'].includes(t.status) && t.codeDeps?.includes(anchor.id))
  if (ids.length > 256 || receiving.length > 256)
    throw new Error('Too many linked assignments for a single review. Inspect individual assignments.')
  const groups = new Map()
  if (!requirements) groups.set(p.cwd, { cwd: p.cwd, workers: [], dependents: [] })
  for (const t of receiving) {
    if (!validId(t.worker) || !validId(t.id) || !ids.every((id) => t.deps?.includes(id)))
      throw new Error('The code dependency list has changed. Review this assignment again.')
    const w = workers.get(t.worker)
    const cwd = w && !w.archived ? w.cwd || p.cwd : undefined
    const key = cwd || t
    const group = groups.get(key) || { cwd, workers: [], dependents: [] }
    if (!group.workers.includes(t.worker)) group.workers.push(t.worker)
    group.dependents.push(t.id)
    groups.set(key, group)
  }
  const refs = ids.map((id) => {
    if (!validId(id)) throw new Error('Invalid prerequisite ID.')
    const item = requirement(tasks.get(id), id)
    if (item.ref) {
      for (const group of groups.values()) {
        if (group.dependents.length !== 1) continue
        const integration = reviewedMerge(tasks.get(group.dependents[0]), tasks.get(id), item.ref)
        if (integration) group.integration = integration
      }
    }
    return item
  })
  if (requirements && anchor.moveCommit) refs.unshift(moveRequirement(anchor))
  const versions = [...new Set([...receiving, ...ids.map((id) => tasks.get(id))])]
    .filter(Boolean)
    .map((t) => [t.status, assignmentVersion(t)])
  return { root: p.cwd, groups: [...groups.values()], refs, versions }
}

// No raw Git errors, absolute paths, filenames, or producer text enter the response.
async function inspectTarget(root, cwd) {
  try {
    if (!cwd || (root !== cwd && !dispatchBranches(root, root).has(cwd))) return
    return await checkCheckout(root, cwd)
  } catch (error) {
    // checkCheckout exposes no error codes. Only its explicit dirty verdict
    // qualifies. An unavailable, foreign or unsupported checkout stays unknown.
    if (
      error.message ===
      'This checkout has staged, unstaged or untracked changes. Review them before checking.'
    )
      return { dirty: true }
  }
}

async function inspectItem(target, ref, budget) {
  if (ref.intervals.length > budget.intervals || performance.now() > budget.until) return invalid(limited)
  budget.intervals -= ref.intervals.length
  const files = { cwd: target.cwd, modes: new Map(), stamps: new Map() }
  try {
    const issue = await checkRequiredRevision(target.cwd, ref, target, files, budget)
    if (issue?.status === 'limit' || performance.now() > budget.until) return invalid(limited)
    if (issue?.status === 'missing')
      return { status: 'missing', reason: 'The required commit is absent from this checkout’s history.' }
    if (issue?.status === 'changed')
      return {
        status: 'changed',
        reason: 'The commit is in history but a required path differs. Compare the revisions.',
      }
    if (issue?.detail) return invalid('The producer ' + issue.detail + ' Review its run history.')
    if (issue) return invalid('Git skips a required path. Check the index and sparse checkout settings.')
    const physical = checkoutIssue(files)
    if (physical)
      return invalid(
        physical.startsWith('Too many prerequisite paths')
          ? limited
          : 'Cannot confirm the files on disk. Check file types, modes and ignored paths.',
      )
    budget.footprints.push(files)
    if (ref.integration?.revision === target.revision)
      return {
        status: 'present',
        reason: 'This prerequisite was integrated in the reviewed merge at the current revision.',
      }
    return { status: 'present', reason: 'The required commit is in history and its affected paths match.' }
  } catch {
    return invalid(
      'Cannot verify the local history or files. Check repository access and commit availability.',
    )
  }
}

async function reviewTarget({ root, refs }, { cwd, workers, dependents, integration }, budget) {
  const result = { project: cwd === root, workers, dependents, items: [] }
  const skip = budget.checkouts-- <= 0 || performance.now() > budget.until
  const state = !skip && (await inspectTarget(root, cwd))
  for (const requirement of refs) {
    const { row, ref, error, pin } = requirement
    let outcome
    if (error) outcome = invalid(error)
    else if (!state) outcome = invalid(skip ? limited : unavailable)
    else if (state.dirty)
      outcome = { status: 'dirty', reason: 'This checkout has local changes. Review them and refresh.' }
    else if (pin && !(await matchesRequiredCheckout(state, pin)))
      outcome = invalid(
        'The reviewed worktree, branch or Git history could not be confirmed. Restore it and refresh.',
      )
    else {
      const receipt = integration?.producer === row.task && !pin ? integration : undefined
      outcome = await inspectItem(state, { ...ref, integration: receipt }, budget)
      if (receipt && receipt.revision === state.revision && outcome.status === 'present')
        budget.pins.push({ state, pin: receipt })
      if (pin) {
        const differences = await moveDifferences(state, requirement, outcome.status, budget)
        if (differences) outcome.differences = differences
        budget.pins.push({ state, pin })
      }
    }
    result.items.push({ ...row, ...outcome })
  }
  if (state && !state.dirty) {
    budget.states.push(state)
    result.revision = state.revision
    if (state.branch.length <= 256 && !/[\p{Cc}\p{Cf}]/u.test(state.branch)) result.branch = state.branch
  }
  return result
}

export async function reviewIntegration(p, a) {
  if (
    a?.type !== 'reviewIntegration' ||
    !validId(a.task) ||
    !['requirements', 'targets'].includes(a.view) ||
    Object.keys(a).some((k) => !allowed.has(k))
  )
    throw new Error('Choose a review view and assignment only.')
  if (active >= 3) throw new Error('Other reviews are running. Try again in a moment.')
  const request = { ...a }
  const scope = select(p, request)
  const stamp = JSON.stringify(scope)
  active++
  try {
    const budget = {
      checkouts: 12,
      intervals: 64,
      paths: 4096,
      bytes: 256 * 1024,
      until: performance.now() + 10000,
      states: [],
      footprints: [],
      pins: [],
    }
    const targets = []
    for (const group of scope.groups) targets.push(await reviewTarget(scope, group, budget))
    // Revalidate after every target has been inspected. A Git-clean working
    // tree alone cannot detect a deleted file reappearing as an ignored path.
    for (const state of budget.states) {
      const after = await checkCheckout(scope.root, state.cwd).catch(() => null)
      if (!after || ['identity', 'cwd', 'branch', 'revision'].some((k) => after[k] !== state[k]))
        throw new Error(stale)
    }
    for (const { state, pin } of budget.pins) {
      if (!(await matchesRequiredCheckout(state, pin))) throw new Error(stale)
    }
    if (budget.footprints.some((files) => checkoutIssue(files))) throw new Error(stale)
    try {
      if (JSON.stringify(select(p, request)) !== stamp) throw new Error(stale)
    } catch {
      throw new Error(stale)
    }
    const partial = targets.some((t) => t.items.some((x) => x.reason === limited))
    const result = { project: request.project, task: request.task, view: request.view, targets, partial }
    if (partial)
      result.note = 'Some entries exceeded the review budget. Inspect their run history separately.'
    return result
  } finally {
    active--
  }
}
