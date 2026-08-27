import { plainQuestion } from './question-title.mjs'
import { id } from './store.mjs'
import { addChat, addReply } from './conversation.mjs'
import { answerVersion } from './answer-version.mjs'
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
      text: i.title + ' ' + answer,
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

// Only ordinary matching questions in the selected project can share an
// answer. In particular, never infer permission from a title or recommendation.
function eligible(project, issue, title) {
  if (!issue || plainQuestion(issue) !== title) return false
  const owner = project.workers.find((w) => w.id === issue.worker)
  if (!owner || owner.archived || owner.run?.stop) return false
  if (
    issue.task &&
    !project.tasks.some((t) => t.id === issue.task && t.worker === owner.id && t.status === 'blocked')
  )
    return false
  if (project.demo) return issue.request == null
  // A dynamic tool call waits on a live RPC. Imported threads can instead
  // leave a question as the final line of a completed turn.
  if (issue.request != null)
    return issue.method === 'relay' && !!owner.run?.turn && owner.run.task === issue.task
  return !!issue.task && !owner.run
}

export function resolveGroup(project, request, resolve) {
  const { ids, title, answer, expectedAnswerVersions } = request
  if (
    !Array.isArray(ids) ||
    ids.length < 2 ||
    ids.length > 25 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => typeof id !== 'string' || !id) ||
    typeof title !== 'string' ||
    !title.trim() ||
    typeof answer !== 'string' ||
    !answer.trim()
  )
    throw new Error('Select 2 to 25 matching questions and enter an answer.')
  const issues = ids.map((id) => project.issues.find((i) => i.id === id))
  // The user may deselect a recipient, but every recommendation in the
  // comparison informed the review. Check the entire set before any RPC.
  let current = true
  if (expectedAnswerVersions !== undefined) {
    const reviewed = project.issues
      .filter((i) => plainQuestion(i) === title)
      .map((i) => answerVersion(project, i))
      .sort()
    current =
      Array.isArray(expectedAnswerVersions) &&
      reviewed.length === expectedAnswerVersions.length &&
      reviewed.every((version, index) => version === expectedAnswerVersions[index])
  }
  if (!current || !issues.every((i) => eligible(project, i, title)))
    throw new Error('These questions changed. Review the remaining requests before answering.')

  // Validate the complete selection before the first reply. The provider
  // cannot atomically commit several responses, so record each success and
  // identify exactly what is left if the connection is lost part way through.
  const progress = (count) => ({
    resolved: ids.slice(0, count),
    remaining: ids.slice(count),
    ...(count < ids.length && {
      error: 'Delivery stopped. Check the connection and review unanswered questions before retrying.',
    }),
  })
  // Save each successful prefix under the original key in the very same
  // write as that decision. A restart between replies can replay the exact
  // durable subset without sending any of the remaining answers.
  const batch = {}
  for (const [index, issue] of issues.entries()) {
    batch.progress = progress(index + 1)
    try {
      resolve(issue, request, batch)
    } catch {
      return progress(index)
    }
  }
  return batch.progress
}
