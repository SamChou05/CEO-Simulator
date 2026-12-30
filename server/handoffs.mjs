import { noCheckout } from './agent-modules.mjs'
import { inspectCheckout } from './checks/checkout.mjs'
import { matchesRequiredCheckout, requiredCheckout } from './move-checkout-git.mjs'
import { dispatchBranches, git, inspect } from './git.mjs'
import { addFootprint, changedPaths, checkoutIssue } from './handoff-files.mjs'

// Observations describe an entire checkout. They are never proof that one
// particular person or agent authored a change.
export async function observe(cwd) {
  try {
    const { branch, head, rows } = await inspect(cwd, { evidence: true })
    // Status displays a short SHA for both detached HEAD and a literal
    // "(detached)" branch. Only a matching, bound local ref resolves it.
    if (head && branch === head.slice(0, 8)) {
      const bound = await inspectCheckout(cwd, cwd).catch(() => undefined)
      if (bound?.branch === '(detached)' && bound.revision === head)
        return { branch: bound.branch, revision: head, dirty: rows.size > 0 || bound.dirty }
    }
    return { branch, revision: head, dirty: rows.size > 0 }
  } catch (err) {
    return { error: err.message }
  }
}

export function codeDependencies(p, deps, value = [], existing = []) {
  if (!Array.isArray(value) || !value.every((k) => deps.includes(k)))
    throw new Error('Each code prerequisite must also be a task dependency.')
  if (p.demo && value.length) throw new Error('Code prerequisites require a local Git repository.')
  for (const key of value) {
    if (existing.includes(key)) continue
    const producer = p.tasks.find((t) => t.id === key)
    if (noCheckout(p.workers.find((w) => w.id === producer?.worker)))
      throw new Error('A no-checkout agent can provide a result but cannot supply code.')
    if (producer?.subagentGrant?.lead) throw new Error('A model team can provide a text result only.')
    if (producer?.planOnly || producer?.status === 'cancelled')
      throw new Error(
        'A read-only plan or cancelled assignment cannot provide code. Choose Result available.',
      )
  }
  return [...new Set(value)]
}

export function attemptOf(p, run) {
  const record = run.task
    ? p.tasks.find((t) => t.id === run.task)
    : p.messages.find((m) => m.id === run.delivery)
  return record?.attempts?.find((a) => a.id === run.key)
}

export function recordAttempt(p, w, run, record, before, verified) {
  const textOnly = !!run.modelTeam || w.provider === 'claude' || noCheckout(w)
  const cwd = textOnly ? '' : w.cwd || p.cwd
  const peers = textOnly
    ? []
    : p.workers.filter(
        (other) =>
          other !== w &&
          !other.run?.modelTeam &&
          !noCheckout(other) &&
          other.provider !== 'claude' &&
          !other.archived &&
          (other.cwd || p.cwd) === cwd,
      )
  const attempt = {
    id: run.key,
    worker: w.id,
    cwd,
    ...(textOnly && {
      ...(run.modelTeam || noCheckout(w) ? { noCheckout: true } : { provider: 'claude' }),
      after: { error: 'No checkout for a text assignment.' },
    }),
    shared: !textOnly && (!w.cwd || peers.length > 0),
    status: 'working',
    startedAt: Date.now(),
    before: textOnly && !before ? { error: 'No checkout for a text assignment.' } : before,
    verified,
  }
  for (const peer of peers) {
    const concurrent = peer.run && attemptOf(p, peer.run)
    if (concurrent) {
      concurrent.shared = attempt.shared = true
      concurrent.concurrent = attempt.concurrent = true
    }
  }
  record.attempts ??= []
  record.attempts.push(attempt)
  return attempt
}

export function endAttempt(p, run, status, reason) {
  const attempt = attemptOf(p, run)
  if (!attempt) return
  attempt.status = status
  attempt.reason = reason
  attempt.endedAt = Date.now()
  if (run.turn) attempt.turn = run.turn
  // On disconnect or crash there is no trustworthy end-of-turn snapshot.
  // A later read could include unrelated work done before reconnect.
  attempt.after ??= { error: 'No final checkout observation was recorded.' }
}

const sha = (s) => typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)
const title = (t) => '“' + t.title.slice(0, 80) + '”'
const missing = (t, why) => ({
  detail: why,
  reason: title(t) + ' ' + why + ' Use a verified follow-up task or choose Result available after review.',
})

// A peer question, a review round or a final summary may split one assignment
// across turns. Walk only a continuous, clean chain on the same checkout.
export function handoffProof(t) {
  if (t.planOnly || t.status === 'cancelled') return missing(t, 'cannot provide a verified commit.')
  const attempts = t.attempts || []
  const last = attempts.at(-1)
  if (!last?.turn || last.status !== 'completed') return missing(t, 'has no completed turn evidence.')
  const after = last.after
  if (!last.worker || !last.cwd || !after?.branch)
    return missing(t, 'has incomplete checkout identity evidence.')
  const intervals = []
  let before
  for (let i = attempts.length - 1; i >= 0; --i) {
    const a = attempts[i]
    if (
      a.worker !== last.worker ||
      a.cwd !== last.cwd ||
      a.status !== 'completed' ||
      !a.turn ||
      (before && before.revision !== a.after?.revision)
    ) {
      // A retry can start a fresh chain, but never discard an earlier
      // contribution and verify only the last round of review changes.
      const earlier = attempts.slice(0, i + 1).some((item) => {
        const from = item.before?.revision
        const to = item.after?.revision
        if (sha(from) && sha(to) && from !== to) return true
        return (
          item.status === 'completed' &&
          (!sha(from) || !sha(to) || item.before?.dirty !== false || item.after?.dirty !== false)
        )
      })
      if (earlier) return missing(t, 'has a gap in checkout evidence between turns.')
      break
    }
    if (a.concurrent) return missing(t, 'ran alongside another turn in the same checkout.')
    if (a.before?.dirty || a.after?.dirty) return missing(t, 'started or finished with uncommitted changes.')
    if (a.before?.dirty !== false || a.after?.dirty !== false)
      return missing(t, 'has no clean checkout observations.')
    if (!sha(a.before?.revision) || !sha(a.after?.revision))
      return missing(t, 'has incomplete Git revision evidence.')
    if (a.before.branch !== after.branch || a.after.branch !== after.branch)
      return missing(t, 'changed branches during the assignment.')
    if (a.before.revision !== a.after.revision) intervals.push([a.before.revision, a.after.revision])
    before = a.before
  }
  if (before && before.revision !== after.revision)
    return { base: before.revision, revision: after.revision, intervals }
  return missing(t, 'did not record a new commit.')
}

async function ancestor(cwd, base, head) {
  if (base === head) return true
  return (await git(cwd, ['--no-replace-objects', 'merge-base', base, head])).trim() === base
}

// Git status deliberately skips assume-unchanged paths and paths omitted by
// a sparse checkout. Check the relevant index flags before trusting it. Keep
// each invocation bounded even for bulk renames or generated directories.
async function hiddenPath(cwd, paths) {
  const names = [...paths]
  for (let i = 0; i < names.length;) {
    const batch = []
    let bytes = 0
    while (i < names.length && bytes < 64 * 1024) {
      const path = names[i++]
      if (path.includes('\uFFFD')) throw new Error('Cannot verify a filename with ambiguous encoding.')
      bytes += Buffer.byteLength(path) + 1
      batch.push(path)
    }
    const rows = await git(cwd, ['ls-files', '-v', '-z', '--', ...batch])
    for (const row of rows.split('\0')) {
      if (row && row[0] !== 'H') return row.slice(2)
    }
  }
}

export function targetIssue(state, expected) {
  if (state.error) return 'Cannot inspect the target checkout. ' + state.error
  if (!sha(state.revision)) return 'The target checkout needs an initial commit. Then recheck.'
  if (state.dirty !== false) return 'The target checkout has uncommitted changes. Clean it and recheck.'
  if (expected && (state.revision !== expected.revision || state.branch !== expected.branch))
    return 'The target checkout changed during verification. Recheck its current revision.'
  if (expected?.files) return checkoutIssue(expected.files)
}

// A reviewed merge may legitimately combine both branches in one file.
// Its exception belongs to one prerequisite, receiver and check generation.
// Never accept a later edit, another branch or a merely similar merge.
export function reviewedMerge(t, dep, proof) {
  const receipt = t.integration
  if (
    receipt &&
    t.requireCheck &&
    !t.moveCommit &&
    receipt.task === t.id &&
    receipt.worker === t.worker &&
    receipt.generation &&
    receipt.generation === t.checkGeneration &&
    receipt.producer === dep.id &&
    receipt.attempt === dep.attempts?.at(-1)?.id &&
    receipt.source === proof.revision &&
    receipt.base === proof.base &&
    sha(receipt.parent) &&
    sha(receipt.revision)
  )
    return receipt
}

async function matchesMerge(target, receipt) {
  if (!receipt || target.revision !== receipt.revision || !(await matchesRequiredCheckout(target, receipt)))
    return false
  const parents = await git(target.cwd, [
    '--no-replace-objects',
    '-c',
    'core.commitGraph=false',
    'rev-list',
    '--parents',
    '-n',
    '1',
    receipt.revision,
    '--',
  ])
  return parents === [receipt.revision, receipt.parent, receipt.source].join(' ') + '\n'
}

// The read-only review continues with the next requirement after a failure.
// Dispatch combines all footprints and stops at the first failed proof.
export async function checkRequiredRevision(
  cwd,
  { dep, base, revision, intervals, integration },
  target,
  files,
  review,
) {
  const label = revision.slice(0, 12) + ' from ' + title(dep)
  for (const [from, to] of intervals) {
    if (review && performance.now() > review.until) return { status: 'limit' }
    if (!(await ancestor(cwd, from, to))) return missing(dep, 'changed its Git history.')
  }
  if (!(await ancestor(cwd, revision, target.revision)))
    return {
      status: 'missing',
      reason: 'The target checkout needs commit ' + label + '. Integrate it and recheck.',
    }
  const paths = await changedPaths(cwd, base, revision)
  if (!paths.size) return missing(dep, 'recorded a commit with no file changes.')
  if (review) {
    if (paths.size > review.paths) return { status: 'limit' }
    review.paths -= paths.size
    for (const path of paths.keys()) {
      review.bytes -= Buffer.byteLength(path) + 1
      if (review.bytes < 0) return { status: 'limit' }
    }
  }
  // A commit can be in history but reverted or superseded. Do not
  // silently release a test against a different version of its files.
  if (revision !== target.revision) {
    const newer = await changedPaths(cwd, revision, target.revision)
    if (review && newer.size > 8192) return { status: 'limit' }
    const changed = [...paths.keys()].find((path) => newer.has(path))
    if (changed && !(await matchesMerge(target, integration)))
      return {
        status: 'changed',
        reason: changed + ' differs from ' + label + '. Review the changes and recheck.',
      }
  }
  const hidden = await hiddenPath(cwd, paths.keys())
  if (hidden)
    return {
      reason:
        'Git skips checking ' + hidden + '. Restore the tracked file to normal checkout status and recheck.',
    }
  addFootprint(files.modes, paths)
}

// Only immutable commit IDs observed by Relay go into Git. Never check out,
// fetch, patch, commit, or merge anything to satisfy a prerequisite.
export async function verifyHandoff(p, t, cwd) {
  try {
    const refs = []
    for (const key of t.codeDeps ?? []) {
      const dep = p.tasks.find((x) => x.id === key)
      const proof = handoffProof(dep)
      if (proof.reason) return { reason: proof.reason }
      refs.push({ dep, ...proof, integration: reviewedMerge(t, dep, proof) })
    }
    const pin = t.moveCommit
    if (pin) {
      const { base, revision, worker } = pin
      if (worker !== t.worker || !sha(base) || !sha(revision) || base === revision)
        return { reason: 'The reassignment prerequisite is invalid. Review the task before continuing.' }
      refs.push({ dep: t, base, revision, intervals: [[base, revision]] })
    }
    dispatchBranches(p.cwd, cwd)
    const binding = pin || refs.find((ref) => ref.integration)?.integration
    const target = binding ? await requiredCheckout(p.cwd, cwd, binding) : await observe(cwd)
    const reason = targetIssue(target)
    if (reason) return { reason }
    const verified = []
    const files = { cwd, modes: new Map(), stamps: new Map() }
    for (const ref of refs) {
      const issue = await checkRequiredRevision(cwd, ref, target, files)
      if (issue) return { reason: issue.reason }
      if (ref.dep !== t)
        verified.push({
          task: ref.dep.id,
          revision: ref.revision,
          ...(ref.integration?.revision === target.revision && { integratedRevision: target.revision }),
        })
    }
    const issue = checkoutIssue(files)
    if (issue) return { reason: issue }
    // Keep the physical checks local to this dispatch. targetIssue repeats
    // them after binding, without serializing paths into an agent's context.
    target.files = files
    return { verified, target, ...(pin && { moveCommit: pin }) }
  } catch (err) {
    return {
      reason:
        'Cannot verify the required revisions. ' +
        err.message +
        ' Recheck after restoring the checkout and commit history.',
    }
  }
}
