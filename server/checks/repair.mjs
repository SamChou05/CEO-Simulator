/** @typedef {import('../../src/types').Project} Project */
/** @typedef {import('../../src/types').Task} Task */
/** @typedef {import('../../src/types').Worker} Worker */
/** @typedef {import('../../src/checks/types').CheckRun} CheckRun */
/** @typedef {import('../evidence.mjs').CheckEvidence} CheckEvidence */
/** @typedef {{evidence:CheckEvidence, recipient:Worker, run:CheckRun, prior?:Task, expectedCheckRepair:string}} RepairReview */
/** @typedef {CheckRun & { generation:string, identity:string, fingerprint:string }} StoredRun */

// Also used by the browser. Only this allowlist becomes an untrusted reference.
// In particular, the command, working directory, approval, reason, output and
// matching hashes are not text for the agent.
const digest = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const validStream = (s) => Number.isSafeInteger(s?.bytes) && s.bytes >= 0 && digest(s.digest)
const unique = (rows, id) => {
  const matches = rows?.filter((row) => row?.id === id)
  if (matches?.length === 1) return matches[0]
}

/** @param {StoredRun} run */
function summary(run) {
  if (
    !run ||
    !['failed', 'timedOut'].includes(run.status) ||
    !['package.json', 'relay.json'].includes(run.source) ||
    typeof run.name !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,79}$/.test(run.name) ||
    !Number.isSafeInteger(run.startedAt) ||
    run.startedAt < 1 ||
    !Number.isSafeInteger(run.endedAt) ||
    run.endedAt < run.startedAt ||
    !Number.isFinite(new Date(run.endedAt).getTime()) ||
    (run.code !== undefined && (!Number.isInteger(run.code) || run.code < 0 || run.code > 255)) ||
    (run.signal !== undefined && (typeof run.signal !== 'string' || !/^SIG[A-Z0-9]+$/.test(run.signal))) ||
    (run.signal && run.code !== undefined) ||
    typeof run.revision !== 'string' ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(run.revision) ||
    typeof run.branch !== 'string' ||
    !run.branch ||
    !digest(run.identity) ||
    !digest(run.fingerprint) ||
    !validStream(run.stdout) ||
    !validStream(run.stderr)
  )
    return
  return JSON.stringify(
    {
      source: run.source,
      action: run.name,
      outcome: run.status,
      exitCode: run.code ?? null,
      signal: run.signal ?? null,
      branch: /^[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/.test(run.branch) ? run.branch : null,
      revision: run.revision,
      startedAt: run.startedAt,
      endedAt: run.endedAt,
    },
    null,
    2,
  )
}

// Historical navigation survives edits and new runs. Do not require this
// assignment or checkout to still be the current one for that purpose.
/** @param {Project} project @param {CheckEvidence} evidence @returns {{task:Task,run:CheckRun}|undefined} */
export function originalCheck(project, evidence) {
  const s = evidence?.source
  if (evidence?.kind !== 'check' || evidence.edited !== false || s?.project !== project.id) return
  const task = unique(project.tasks, s.task)
  const run = unique(task?.checkRuns, s.run)
  if (
    run &&
    run.worker === s.worker &&
    run.generation === s.generation &&
    evidence.text &&
    summary(run) === evidence.text
  )
    return { task, run }
}

/**
 * @param {Project} project
 * @param {Task|undefined} task
 * @param {string|undefined} [version] Server computes the version from live fields.
 * @returns {RepairReview|undefined}
 */
export function reviewCheckRepair(project, task, version = task?.assignmentVersion) {
  if (
    project.demo ||
    !project.cwd ||
    !task?.requireCheck ||
    task.status !== 'waiting' ||
    !task.checkGeneration ||
    !version ||
    !/^[a-f0-9]{32}$/.test(version) ||
    unique(project.tasks, task.id) !== task ||
    !Array.isArray(task.checkRuns)
  )
    return
  const run = task.checkRuns.at(-1)
  const recipient = unique(project.workers, task.worker)
  if (
    !run?.id ||
    unique(task.checkRuns, run.id) !== run ||
    !recipient ||
    recipient.archived ||
    run.worker !== recipient.id ||
    run.generation !== task.checkGeneration ||
    run.cwd !== (recipient.cwd || project.cwd)
  )
    return
  const text = summary(run)
  if (!text) return
  const source = {
    project: project.id,
    task: task.id,
    run: run.id,
    worker: recipient.id,
    generation: task.checkGeneration,
    version,
  }
  const linked = project.tasks.filter((t) => {
    const ref = t.evidence
    return ref?.kind === 'check' && ref.source?.task === task.id && ref.source.run === run.id
  })
  const [prior] = linked
  if (
    prior &&
    (linked.length > 1 ||
      unique(project.tasks, prior.id) !== prior ||
      prior.worker !== recipient.id ||
      originalCheck(project, prior.evidence)?.run !== run)
  )
    return
  const expectedCheckRepair = JSON.stringify([
    source,
    text,
    run.branch,
    run.identity,
    run.fingerprint,
    run.stdout.bytes,
    run.stdout.digest,
    run.stderr.bytes,
    run.stderr.digest,
    recipient.name,
    recipient.role,
    recipient.cwd ? recipient.branch : project.branch,
    recipient.profileRevision ?? 0,
    !!recipient.lead,
    !!recipient.queuePaused,
    !!project.paused,
  ])
  return {
    recipient,
    run,
    prior,
    expectedCheckRepair,
    evidence: { kind: 'check', source, text, edited: false },
  }
}
