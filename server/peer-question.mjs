import { stageAnswer } from './decisions.mjs'
import { retireStaleReplies } from './delivery.mjs'
import { writeQueue } from './queue-write.mjs'
import { openIssue } from './scheduling.mjs'
import { id } from './store.mjs'
import { short } from './turn-context.mjs'
import { tagUsageMessage } from './usage/index.mjs'
import { check } from './validation.mjs'
import { uniqueWorker } from './worker-location.mjs'

// A live request may have left its task blocked while this escalation was
// open. Closing it can restore the asking turn, never start or revive one.
export function restorePeerTask(p, issue, question) {
  const { task, worker } = issue
  if (!task || task !== question.task || worker !== question.from || openIssue(p, worker)) return
  const asker = uniqueWorker(p, worker)
  const run = asker?.run
  if (
    !run?.turn ||
    !run.key ||
    asker.archived ||
    run.stop ||
    run.finishing ||
    run.task !== task ||
    run.key !== question.senderAttempt
  )
    return
  const [assignment, duplicate] = p.tasks.filter((t) => t.id === task)
  if (duplicate || assignment?.worker !== worker || assignment.status !== 'blocked') return
  const attempt = assignment.attempts?.at(-1)
  if (
    attempt?.status === 'working' &&
    attempt.id === run.key &&
    attempt.worker === worker &&
    attempt.turn === run.turn
  )
    assignment.status = 'working'
}

// The specialist's turn already ended. Record the Inbox decision and its
// reply in one transaction before either can release the asking thread.
export function answerPeerQuestion(c, p, original, a, answer) {
  const asker = c.pick(p, original.worker)
  const replyId = writeQueue(c, p, a, (draft, log, onCommit) => {
    const issue = draft.issues.find((i) => i.id === original.id)
    const question = draft.messages.find((m) => m.id === issue.message)
    check(
      issue.request == null &&
        !issue.op &&
        question?.kind === 'question' &&
        question.state === 'received' &&
        !question.dismissed &&
        question.from === asker.id &&
        question.to &&
        question.to !== asker.id &&
        question.task === issue.task,
      'Question is not open',
    )

    // The specialist may have started unrelated work since receiving this
    // question. Bind the answer only to the original asking assignment.
    const at = Date.now()
    const reply = {
      id: id(),
      from: question.to,
      to: asker.id,
      kind: 'message',
      text: answer,
      files: '',
      remaining: '',
      at,
      state: 'sent',
      replyTo: question.id,
      resume: question.task,
      createdByUser: true,
    }
    tagUsageMessage(draft, reply)
    draft.messages.unshift(reply)
    Object.assign(question, { state: 'acted', actedAt: at, actedByUser: true, result: answer })
    issue.closed = answer
    log(reply.from, 'message', 'Sent a message to ' + asker.name, reply.id, reply.files)
    for (const m of retireStaleReplies(draft, [reply]))
      log(m.to, 'message', 'Retired a reply to an unavailable assignment', m.id, m.dismissReason)

    const note = stageAnswer(p, draft, asker, issue, answer, undefined, onCommit)
    issue.peerReply = { id: reply.id, decision: note.id }
    restorePeerTask(draft, issue, question)
    log(asker.id, 'decision', 'Resolved “' + short(issue.title) + '”', issue.id, answer)
    onCommit(() => p.messages.unshift(reply))
    return reply.id
  })
  c.pump(p)
  return replyId
}
