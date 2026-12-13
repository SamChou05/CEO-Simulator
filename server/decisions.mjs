import { deliveryReport } from './group-report.mjs'
import { decisionText, plainQuestion } from './question-title.mjs'
import { id } from './store.mjs'
import { addChat, addReply } from './conversation.mjs'
import { answerVersion } from './answer-version.mjs'
import { actionDigest } from './request-digest.mjs'
import { writeQueue } from './queue-write.mjs'
import { interruptForDismissal } from './queue-decisions.mjs'
import { decisionContinuation } from './project-notes.mjs'
import { task, waiting, openIssue } from './scheduling.mjs'
import { short } from './turn-context.mjs'

export function recordAnswer(p, w, i, answer, batch) {
  const source = addChat(w, 'user', answer)
  let note = batch?.note
  if (!note) {
    note = {
      id: id(),
      at: Date.now(),
      worker: w.id,
      source,
      text: decisionText(i.title, answer),
      decision: true,
      issue: i.id,
    }
    p.notes.unshift(note)
    if (batch) {
      batch.note = note
      note.sources = []
    }
  }
  if (i.op && i.request != null) Object.assign(p.calls[i.op], { note: note.id, revision: note.revision ?? 1 })
  batch?.note.sources.push({ worker: w.id, issue: i.id, source })
  return note
}

// Stage the chat source and shared note together. A failed second answer
// must not append to a note already committed by the first recipient.
export function stageAnswer(live, p, worker, i, answer, batch, onCommit) {
  const w = { ...worker, chat: [...worker.chat] }
  p.workers = p.workers.map((row) => (row === worker ? w : row))
  const prior = batch?.note
  const staged = batch && { note: prior && { ...prior, sources: [...prior.sources] } }
  p.notes = prior ? p.notes.map((row) => (row === prior ? staged.note : row)) : [...p.notes]
  const note = recordAnswer(p, w, i, answer, staged)
  if (p.demo) addReply(w, id(), 'I’ll use that decision to continue the assignment.')
  onCommit(() => {
    worker.chat = w.chat
    if (prior) prior.sources = staged.note.sources
    else {
      live.notes.unshift(note)
      if (batch) batch.note = staged.note
    }
  })
  return note
}

// Final-line questions have no provider request. Their answer authorizes
// a new turn. Commit each source independently, including in a mixed batch
// where previous answers may already have reached live Codex turns.
export function answerLocally(c, live, worker, issue, a, answer, batch) {
  writeQueue(c, live, a, (p, log, onCommit) => {
    const i = p.issues.find((row) => row.id === issue.id)
    const t = i.task && task(p, i.task)
    const note = stageAnswer(live, p, worker, i, answer, batch, onCommit)
    if (!p.demo && t) {
      if (!t.decisionRefs?.some((ref) => ref.id === note.id))
        t.decisionRefs = [...(t.decisionRefs ?? []), { id: note.id, revision: 1 }]
      t.continuation = decisionContinuation
      // A partial answer must not run the sender ahead of a pending peer.
      if (waiting(p, t.worker).some((m) => m.task === t.id)) t.peer = true
      if (t.attempts?.at(-1)?.dismissedQuestion) interruptForDismissal(p, t, log)
      else t.status = 'queued'
    }
    i.closed = answer
    if (t?.status === 'blocked' && !openIssue(p, worker.id)) t.status = 'working'
    log(worker.id, 'decision', 'Resolved “' + short(i.title) + '”', i.id, answer)
    return batch?.progress
  })
}

// Index before filtering. A closed question, permission or archived worker
// sharing the same ID makes that address ambiguous in either order.
function uniqueRows(rows) {
  const index = new Map()
  for (const row of rows) {
    if (row.id) index.set(row.id, index.has(row.id) ? null : row)
  }
  return index
}

// Only ordinary matching questions in the selected project can share an
// answer. In particular, never infer permission from a title or recommendation.
function eligible({ demo, workers, tasks }, issue, title) {
  if (!issue || plainQuestion(issue) !== title) return false
  const owner = workers.get(issue.worker)
  if (!owner || owner.archived || owner.run?.stop) return false
  if (issue.task != null) {
    const assignment = tasks.get(issue.task)
    if (!assignment || assignment.worker !== owner.id || assignment.status !== 'blocked') return false
  }
  if (demo) return issue.request == null
  // A dynamic tool call waits on a live RPC. Imported threads can instead
  // leave a question as the final line of a completed turn.
  if (issue.request != null)
    return issue.method === 'relay' && !!owner.run?.turn && owner.run.task === issue.task
  return !!issue.task && !owner.run
}

function validGroup({ ids, title, answer }) {
  return (
    Array.isArray(ids) &&
    ids.length >= 2 &&
    ids.length <= 25 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => typeof id === 'string' && !!id) &&
    typeof title === 'string' &&
    !!title.trim() &&
    typeof answer === 'string' &&
    !!answer.trim()
  )
}

const groupProgress = (ids, count) => ({
  resolved: ids.slice(0, count),
  remaining: ids.slice(count),
  ...(count < ids.length && {
    error: 'Delivery stopped. Check the connection and review unanswered questions before retrying.',
  }),
})

// A receipt is about the original review, including unselected questions.
// Never re-evaluate today's group or replay a mutation to discover its result.
export function readGroupAnswer(p, a) {
  const {
    type,
    key: readKey,
    project,
    receiptKey: key,
    ids,
    title,
    answer,
    expectedAnswerVersions,
    ...extra
  } = a
  if (
    type !== 'readGroupAnswer' ||
    typeof readKey !== 'string' ||
    !readKey.trim() ||
    Object.keys(extra).length ||
    project !== p.id ||
    typeof key !== 'string' ||
    !key.trim() ||
    !validGroup(a) ||
    !Array.isArray(expectedAnswerVersions) ||
    expectedAnswerVersions.length < ids.length ||
    !expectedAnswerVersions.every(
      (v, i, versions) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v) && (!i || v > versions[i - 1]),
    )
  )
    return null
  const receipt = p.calls?.['action:' + key.trim()]
  const original = { type: 'resolveGroup', project, key, ids, title, answer, expectedAnswerVersions }
  if (!receipt?.actionRequest || receipt.actionRequest !== actionDigest(original)) return null

  // Only a positive prefix is committed alongside a decision. An empty report
  // can remain in memory if the generic action receipt failed to save.
  const report = deliveryReport(receipt.result, ids)
  return report?.resolved.length ? groupProgress(ids, report.resolved.length) : null
}

export function resolveGroup(project, request, resolve) {
  const { ids, title, expectedAnswerVersions } = request
  if (!validGroup(request)) throw new Error('Select 2 to 25 matching questions and enter an answer.')
  const byId = uniqueRows(project.issues)
  const routes = {
    demo: project.demo,
    workers: uniqueRows(project.workers),
    tasks: uniqueRows(project.tasks),
  }
  const issues = ids.map((id) => byId.get(id))
  // The user may deselect a recipient, but every recommendation in the
  // comparison informed the review. Check the entire set before any RPC.
  let current = true
  if (expectedAnswerVersions !== undefined) {
    const reviewed = project.issues.filter((i) => plainQuestion(i) === title)
    current =
      Array.isArray(expectedAnswerVersions) &&
      reviewed.length === expectedAnswerVersions.length &&
      reviewed.every((i) => byId.get(i.id) === i && eligible(routes, i, title)) &&
      reviewed
        .map((i) => answerVersion(project, i))
        .sort()
        .every((version, index) => version === expectedAnswerVersions[index])
  }
  if (!current || !issues.every((i) => eligible(routes, i, title)))
    throw new Error('These questions changed. Review the remaining requests before answering.')

  // The provider cannot commit replies atomically. Save each successful
  // prefix with its decision so a restart never replays the remaining answers.
  const batch = {}
  for (const [index, issue] of issues.entries()) {
    batch.progress = groupProgress(ids, index + 1)
    try {
      resolve(issue, request, batch)
    } catch {
      return groupProgress(ids, index)
    }
  }
  return batch.progress
}
