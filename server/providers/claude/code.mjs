import { randomUUID } from 'node:crypto'
import { checkedCodeChange, proposalProof, stale } from './code-proof.mjs'
import { missionVersion } from '../../missions/authority.mjs'
import { writeQueue } from '../../queue-write.mjs'
import { requestDigest } from '../../request-digest.mjs'
import { startTrace } from '../../traces.mjs'
import { check, required } from '../../validation.mjs'
import { uniqueWorker } from '../../worker-location.mjs'
import { codeDestination, codeEdits, codePrompt, createCodeBranch, readCode } from './code-git.mjs'
import { textAssignmentHold } from './dispatch.mjs'
import { freshTextWorker } from './reviewed.mjs'

const expired = 'This review expired or was already used. Preview again.'
const prior = (p, w) => p.tasks.filter((t) => t.worker === w.id)

// A first proposal starts on a fresh connection. Follow-ups resume only this
// user's proposal conversation. Never silently carry a prior text assignment.
function conversation(c, p, w) {
  const history = prior(p, w)
  check(
    w?.provider === 'claude' &&
      !w.archived &&
      !w.run &&
      !p.demo &&
      !textAssignmentHold(c, p, w) &&
      !p.issues.some((i) => i.worker === w.id && !i.closed) &&
      (freshTextWorker(p, w) ||
        (w.codex &&
          history.length &&
          history.every((t) => t.claudePatch && ['completed', 'cancelled'].includes(t.status)))),
    'Choose a fresh Claude agent or finish the current proposal first.',
  )
  return requestDigest([w.codex, history.map((t) => [t.id, t.status])])
}

function pending(p, task, issue) {
  check(issue && !issue.closed && !issue.acceptance && task?.status === 'blocked' && !p.storageHold, stale)
  return proposalProof(p, task, issue)
}

function sourceCheckout(p, source) {
  if (source == null) return { cwd: p.cwd }
  const issue = p.issues.find((row) => row.id === source)
  const task = p.tasks.find((row) => row.id === issue?.task)
  check(issue?.closed && (task?.status === 'cancelled' || task?.status === 'completed'), stale)
  return checkedCodeChange(p, task, issue)
}

export class ClaudeChanges {
  reviews = new Map()
  writes = new Set()

  save(review) {
    const key = randomUUID()
    if (this.reviews.size >= 50) this.reviews.delete(this.reviews.keys().next().value)
    this.reviews.set(key, { ...review, expires: Date.now() + 300000 })
    const timer = setTimeout(() => this.reviews.delete(key), 300000)
    timer.unref()
    return key
  }

  take(key, kind, p) {
    const item = this.reviews.get(key)
    check(item?.kind === kind && item.project === p && item.expires > Date.now(), expired)
    this.reviews.delete(key)
    return item
  }

  async preview(c, p, a) {
    const worker = check(uniqueWorker(p, a.worker), stale)
    const previous = conversation(c, p, worker)
    const owner = missionVersion(p, worker, c.modelCatalog())
    const title = required(a.title, 'Goal')
    const source = sourceCheckout(p, a.source)
    const { base, dirty, files } = await readCode(p.cwd, source.cwd, a.paths)
    if (source.revision)
      check(
        source.revision === base.revision &&
          source.branch === base.branch &&
          source.identity === base.identity,
        stale,
      )
    const prompt = codePrompt(title, files)
    check(
      previous === conversation(c, p, worker) && owner === missionVersion(p, worker, c.modelCatalog()),
      stale,
    )
    const metadata = {
      base,
      paths: a.paths,
      account: worker.accountId,
      model: worker.model,
      effort: worker.effort,
      digest: requestDigest(prompt),
    }
    const review = this.save({ kind: 'send', project: p, worker, owner, previous, title, metadata, prompt })
    return {
      review,
      owner,
      title,
      dirty,
      ...metadata,
      files: files.map(({ path, text }) => ({ path, text })),
      continuing: !!worker.codex,
    }
  }

  authorize(c, p, w, t, a) {
    const item = this.take(a.claudePatch, 'send', p)
    check(
      item.worker === w &&
        item.owner === a.expectedTaskOwner &&
        item.previous === conversation(c, p, w) &&
        !a.reviewedText &&
        !a.completionUpdate &&
        !a.expected &&
        !t.context &&
        !t.decisionRefs.length &&
        a.review === true &&
        item.title === t.title,
      stale,
    )
    t.claudePatch = item.metadata
    t.expected =
      'Propose scoped code edits for review. Only Relay can create a branch or run a check after approval.'
    return item.prompt
  }

  async inspect(c, p, a) {
    const issue = p.issues.find((row) => row.id === a.issue)
    const task = p.tasks.find((row) => row.id === issue?.task)
    const proof = pending(p, task, issue)
    const confirm = () =>
      check(
        pending(p, task, issue) === proof &&
          !issue.claudeChange &&
          a.attempt === task.attempts.at(-1).id &&
          p.issues.includes(issue),
        stale,
      )
    confirm()
    const source = task.claudePatch
    const { base, files } = await readCode(p.cwd, source.base.cwd, source.paths)
    check(
      requestDigest(base) === requestDigest(source.base) &&
        requestDigest(codePrompt(task.title, files)) === source.digest,
      stale,
    )
    const proposal = codeEdits(issue.result, files)
    const target = codeDestination(p, issue, c.worktreeRoot)
    confirm()
    const result = { proof, base, target, ...proposal }
    return { confirm, result }
  }

  async review(c, p, a) {
    const { result } = await this.inspect(c, p, a)
    const review = this.save({ kind: 'apply', project: p, digest: requestDigest(result) })
    return { ...result, review }
  }

  async apply(c, p, a) {
    const item = this.take(a.review, 'apply', p)
    check(!this.writes.has(a.issue), 'Wait for the current branch operation to finish.')
    this.writes.add(a.issue)
    const source = p.issues.find((row) => row.id === a.issue)
    const trace = startTrace(c.store?.db, 'coding', {
      provider: 'claude',
      operation: 'review',
      coverage: 'events',
      project: p.id,
      worker: source?.worker,
      task: source?.task,
    })
    let status = 'rejected'
    try {
      const { confirm, result } = await this.inspect(c, p, a)
      check(requestDigest(result) === item.digest, stale)
      const { base, target, changes, proof } = result
      trace.event('approval.accepted', { item: a.issue })
      status = 'failed'
      const receipt = await createCodeBranch(p.cwd, base, target, changes, confirm)
      // A verified Git change can outlive a failed receipt write.
      trace.event('change.applied', { tool: 'file', item: a.issue })
      confirm()
      const revision = writeQueue(c, p, a, (draft, log) => {
        const issue = draft.issues.find((row) => row.id === a.issue)
        const change = { ...receipt, attempt: a.attempt, paths: changes.map((f) => f.path) }
        issue.claudeChange = { ...change, proof: requestDigest([proof, change]) }
        log(issue.worker, 'task', 'Created reviewed branch ' + target.branch, issue.task, receipt.revision)
        return receipt.revision
      })
      status = 'succeeded'
      return revision
    } finally {
      trace.end(status)
      this.writes.delete(a.issue)
    }
  }
}
