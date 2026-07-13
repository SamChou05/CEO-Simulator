import { dispatchBranches, git, inspect } from './git.mjs'

// Observations describe an entire checkout. They are never proof that one
// particular person or agent authored a change.
export async function observe(cwd) {
  try {
    const { branch, head, rows } = await inspect(cwd, { evidence: true })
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
  const cwd = w.cwd || p.cwd
  const peers = p.workers.filter((other) => other !== w && !other.archived && (other.cwd || p.cwd) === cwd)
  const attempt = {
    id: run.key,
    worker: w.id,
    cwd,
    shared: !w.cwd || peers.length > 0,
    status: 'working',
    startedAt: Date.now(),
    before,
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
  reason: title(t) + ' ' + why + ' Use a verified follow-up task or choose Result available after review.',
})

// A peer question, a review round or a final summary may split one assignment
// across turns. Walk only a continuous, clean chain on the same checkout.
function producer(t) {
  if (t.planOnly || t.status === 'cancelled') return missing(t, 'cannot provide a verified commit.')
  const attempts = t.attempts || []
  const last = attempts.at(-1)
  if (!last?.turn || last.status !== 'completed') return missing(t, 'has no completed turn evidence.')
  const after = last.after
  let before
  for (let i = attempts.length - 1; i >= 0; --i) {
    const a = attempts[i]
    if (a.worker !== last.worker || a.cwd !== last.cwd || a.status !== 'completed' || !a.turn) break
    if (before && before.revision !== a.after?.revision) break
    if (a.concurrent) return missing(t, 'ran alongside another turn in the same checkout.')
    if (a.before?.dirty || a.after?.dirty) return missing(t, 'started or finished with uncommitted changes.')
    if (a.before?.dirty !== false || a.after?.dirty !== false)
      return missing(t, 'has no clean checkout observations.')
    if (!sha(a.before?.revision) || !sha(a.after?.revision))
      return missing(t, 'has incomplete Git revision evidence.')
    if (a.before.branch !== after.branch || a.after.branch !== after.branch)
      return missing(t, 'changed branches during the assignment.')
    before = a.before
  }
  if (before && before.revision !== after.revision) return { base: before.revision, revision: after.revision }
  return missing(t, 'did not record a new commit.')
}

async function ancestor(cwd, base, head) {
  if (base === head) return true
  return (await git(cwd, ['--no-replace-objects', 'merge-base', base, head])).trim() === base
}

async function changedPaths(cwd, base, head) {
  const output = await git(cwd, [
    '--no-replace-objects',
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '--ignore-submodules=none',
    '--name-only',
    '-z',
    base,
    head,
    '--',
  ])
  return new Set(output.split('\0').filter(Boolean))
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
  if (state.dirty) return 'The target checkout has uncommitted changes. Clean it and recheck.'
  if (expected && (state.revision !== expected.revision || state.branch !== expected.branch))
    return 'The target checkout changed during verification. Recheck its current revision.'
}

// Only immutable commit IDs observed by Relay go into Git. Never check out,
// fetch, patch, commit, or merge anything to satisfy a prerequisite.
export async function verifyHandoff(p, t, cwd) {
  try {
    const refs = []
    for (const key of t.codeDeps) {
      const dep = p.tasks.find((x) => x.id === key)
      const proof = producer(dep)
      if (proof.reason) return proof
      refs.push({ dep, ...proof })
    }
    dispatchBranches(p.cwd, cwd)
    const target = await observe(cwd)
    const reason = targetIssue(target)
    if (reason) return { reason }
    const verified = []
    for (const { dep, base, revision } of refs) {
      const label = revision.slice(0, 12) + ' from ' + title(dep)
      if (!(await ancestor(cwd, base, revision))) return missing(dep, 'changed its Git history.')
      if (!(await ancestor(cwd, revision, target.revision)))
        return { reason: 'The target checkout needs commit ' + label + '. Integrate it and recheck.' }
      const paths = await changedPaths(cwd, base, revision)
      if (!paths.size) return missing(dep, 'recorded a commit with no file changes.')
      // A commit can be in history but reverted or superseded. Do not
      // silently release a test against a different version of its files.
      if (revision !== target.revision) {
        const newer = await changedPaths(cwd, revision, target.revision)
        const changed = [...paths].find((path) => newer.has(path))
        if (changed)
          return { reason: changed + ' differs from ' + label + '. Review the changes and recheck.' }
      }
      const hidden = await hiddenPath(cwd, paths)
      if (hidden)
        return {
          reason:
            'Git skips checking ' +
            hidden +
            '. Restore the tracked file to normal checkout status and recheck.',
        }
      verified.push({ task: dep.id, revision })
    }
    return { verified, target }
  } catch (err) {
    return {
      reason:
        'Cannot verify the required revisions. ' +
        err.message +
        ' Recheck after restoring the checkout and commit history.',
    }
  }
}
