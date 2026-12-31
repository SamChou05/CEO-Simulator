import { reviewCodingResult } from './coding-trace.mjs'
import { resumeDeliveryMatches, resumeMatches } from './accounts/routing.mjs'
import { uniqueWorker } from './worker-location.mjs'
import { workerAccount } from './worker-profiles.mjs'
import { writeQueue } from './queue-write.mjs'
import { completionMessages } from './completion-rules.mjs'
import { mayShareResult } from './completion-address.mjs'
import { usageWaits } from './usage/budget.mjs'
import { reviewedCancellations } from './dependency-review.mjs'
import { reviewReceipt } from './project-notes.mjs'
import { revisionReceipt } from './attempt-evidence.mjs'
import { checkedCodeChange } from './providers/claude/code-proof.mjs'
import { checkPending, latestCheck } from './checks/requirements.mjs'
import { resumeOutcomes } from './move-outcomes.mjs'
import { canOmitOverlap } from './overlap-report.mjs'
import { checkAssignmentVersion, requireAssignmentVersion } from './assignment-version.mjs'
import { includesDelivery, resumeTask, retireStaleReplies } from './delivery.mjs'
import { dismissStoppedQuestions } from './stop.mjs'
import { resolvePeerGuard } from './peer-guard.mjs'
import { openIssue, revisedDeps, task, waitForChildren } from './scheduling.mjs'
import { nameOf, short } from './turn-context.mjs'
import { revisionContinuation } from './revision-input.mjs'
import { check } from './validation.mjs'
import { id } from './store.mjs'
import { phoneConfirmation } from './phone/guard.mjs'

export function checkResume(c, p, t, a, worker = t.worker) {
  check(['interrupted', 'failed'].includes(t.status), 'Choose an interrupted or failed assignment')
  const outcomes = resumeOutcomes(p, t)
  if (outcomes || a.reviewedOutcomes !== undefined) {
    check(
      outcomes && outcomes.review === a.reviewedOutcomes,
      'Review unconfirmed actions on the current assignment before resuming it.',
    )
    requireAssignmentVersion(t, a)
  } else checkAssignmentVersion(t, a)
  if (outcomes || a.expectedAttemptId !== undefined) {
    const latest = t.attempts?.at(-1)?.id ?? null
    check(
      a.expectedAttemptId === latest && (!outcomes || !!latest),
      'This task has a newer attempt. Review it before resuming.',
    )
  }
  if (p.demo) return

  // Configured offline accounts can queue a retry. A removed or repurposed
  // profile must leave recovery available when the original account returns.
  const w = uniqueWorker(p, t.worker)
  const changed = 'The original worker no longer matches this account or thread. Review the latest turn.'
  check(w && w.id === worker, changed)
  workerAccount(c, w)
  check(resumeMatches(w, t.attempts?.at(-1)), changed)
}

export function replyEvents(p, candidates) {
  return retireStaleReplies(p, candidates).map((m) => ({
    id: id(),
    at: Date.now(),
    worker: m.to,
    kind: 'message',
    text: 'Retired a reply to an unavailable assignment',
    ref: m.id,
    detail: m.dismissReason,
  }))
}

function recordQuestionDismissal(p, m, live, onCommit) {
  if (m.kind !== 'question' || !m.task || m.state === 'acted') return
  const t = p.tasks.find((t) => t.id === m.task && t.worker === m.from)
  if (!t) return
  // Never bind an old question to a newer turn. Legacy questions have
  // no sender attempt and retain only the existing waiting-task behavior.
  if (!m.senderAttempt) return t.status === 'waiting' ? t : undefined
  const attempt = t.attempts?.at(-1)
  if (attempt?.id !== m.senderAttempt || attempt.worker !== m.from) return
  if (!attempt.dismissedQuestion) {
    const original = task(live, t.id)
    const attempts = original.attempts
    t.attempts = [...attempts.slice(0, -1), { ...attempt, dismissedQuestion: m.id }]
    onCommit(() => {
      attempt.dismissedQuestion = m.id
      original.attempts = attempts
    })
  }
  if (t.status === 'waiting') return t
  if (t.status === 'interrupted' || t.status === 'failed') {
    // A disconnect or Stop exchange can already have parked this lead.
    const status = t.status
    if (waitForChildren(p, t)) t.status = status
  }
}

export function interruptForDismissal(p, t, log) {
  // Keep delegated reports mandatory on explicit Resume.
  waitForChildren(p, t)
  t.status = 'interrupted'
  delete t.peer
  log(t.worker, 'task', 'Interrupted after the question was dismissed', t.id)
}

export function dismissRetry(c, live, a) {
  check(
    a.expectedIssue && usageWaits(live).some((w) => w.message === a.id && w.retryIssue === a.expectedIssue),
    'This delivery retry changed or is no longer on hold. Review the latest receipt.',
  )
  const result = writeQueue(c, live, a, (p, log, onCommit) => {
    const m = p.messages.find((m) => m.id === a.id)
    m.dismissed = true
    m.dismissReason = 'Dismissed a retry held by a turn limit.'
    // Resume re-queues the message as sent. Preserve an earlier confirmed
    // receipt even if the latest attempt never reached the recipient.
    if (m.receivedAt) m.state = 'received'
    const sender = recordQuestionDismissal(p, m, live, onCommit)
    if (sender) interruptForDismissal(p, sender, log)
    log(m.to, 'message', 'Dismissed a ' + m.kind + ' retry', m.id, m.dismissReason)
    return m.id
  })
  c.pump(live)
  return result
}

export function resolveQueueIssue(c, live, w, issue, a, answer, verified) {
  if (a[phoneConfirmation])
    check(verified && a[phoneConfirmation](), 'The paired review has expired. Inspect the result again.')
  if (issue.task && task(live, issue.task).subagentGrant?.lead)
    check(
      issue.kind === 'review' ? !a.revise && answer === 'Accept result' : answer === 'Dismiss',
      'Start a new task to approve another model team.',
    )
  if (w.provider === 'claude') {
    check(
      (issue.kind === 'review' && !a.revise && answer === 'Accept result') ||
        (issue.kind !== 'review' && answer === 'Dismiss'),
      'Claude Code cannot resume this attempt. Review the result and start a new text assignment.',
    )
  }
  writeQueue(c, live, a, (p, log, onCommit) => {
    const i = issue.kind === 'exchange' ? issue : p.issues.find((row) => row.id === issue.id)
    const t = i.task && task(p, i.task)
    let dismissedSender
    if (i.kind === 'exchange') {
      const stopped = resolvePeerGuard(p, { ...i, deliveries: a.deliveries }, answer)
      for (const m of stopped) recordQuestionDismissal(p, m, live, onCommit)
      const pair = nameOf(p, i.peer) + ' and ' + w.name
      const event = stopped.length
        ? 'Stopped automatic messages between '
        : 'Allowed six more automatic messages between '
      const count = i.deliveries.length
      const detail =
        (stopped.length ? 'Dismissed ' : 'Released ') + count + (count === 1 ? ' message.' : ' messages.')
      log(w.id, 'message', event + pair, i.message, detail)
      return
    }
    if (i.kind === 'review') {
      check(!i.closed && !checkPending(i), 'Wait for the final check to finish or stop it first.')
      check(!t?.planOnly && !i.proposalId, 'Open the proposal to launch or decline this mission.')
      check(t?.status === 'blocked', 'Review is no longer pending')
      check(
        !Object.hasOwn(a, 'revise') || typeof a.revise === 'boolean',
        'Choose whether to request changes.',
      )
      if (a.revise) {
        if (!p.demo && !t.proposal) i.revisionReceipt = revisionReceipt(p, t, i)
        t.status = 'queued'
        t.continuation = revisionContinuation(answer)
        delete t.result
      } else {
        check(answer === 'Accept result', 'Choose whether to accept this result')
        if (t.ciRepair)
          check(
            verified &&
              verified.fingerprint === t.ciRepair.fingerprint &&
              verified.revision !== t.ciRepair.revision &&
              verified.branch === t.ciRepair.branch &&
              verified.identity === t.ciRepair.identity,
            'Run the approved CI repair check on the new commit before accepting.',
          )
        if (i.checkRuns?.length || verified)
          check(
            verified && verified === latestCheck(i) && verified.id === a.finalCheck,
            'Review the latest final check. It must pass before you can accept this result.',
          )
        i.acceptance = reviewReceipt(p, t, a.reviewChanges)
        if (t.claudePatch && i.claudeChange) i.acceptance.revision = checkedCodeChange(p, t, i).revision
        if (verified) i.acceptance.finalCheck = verified.id
        t.status = 'completed'
      }
    } else if (i.kind === 'dependency') {
      const review = reviewedCancellations(p, t, i, a)
      if (answer === 'Skip cancelled prerequisites') {
        const removed = new Set(review.cancelledPrerequisites)
        t.deps = t.deps.filter((k) => !removed.has(k))
        t.codeDeps = t.codeDeps?.filter((k) => !removed.has(k))
        delete t.waitReason
        t.status = 'queued'
      } else {
        check(answer === 'Cancel task', 'Choose whether to skip the prerequisite')
        c.closeTaskIssues(p, t, answer, 'cancel')
        delete t.resultFilter
        delete t.resultBrief
        t.status = 'cancelled'
      }
      Object.assign(i, review)
    } else if (i.kind === 'overlap') {
      const omit = answer === 'Wait without excerpt'
      if (omit || answer === 'Wait') {
        if (omit) {
          check(
            a.expectedOther === i.other && canOmitOverlap(p, i, t),
            'This file conflict or handoff changed. Review the current assignment.',
          )
          requireAssignmentVersion(t, a)
          const note = t.moveNote
          t.moveNote = { ...note, omitResults: [...(note.omitResults ?? []), i.other] }
        }
        t.deps = revisedDeps(p, t, [...t.deps, i.other])
      } else {
        check(answer === 'Proceed', 'Choose whether to wait')
        t.allowOverlap = true
      }
      t.status = 'queued'
    } else {
      check(['Resume', 'Dismiss'].includes(answer), 'Choose whether to resume')
      const m = p.messages.find((m) => m.id === i.message)
      if (answer === 'Dismiss') dismissStoppedQuestions(p, i)
      if (answer === 'Resume') {
        if (t) {
          checkResume(c, p, t, a, i.worker)
          resumeTask(p, t)
        }
        if (!p.demo && !t && i.message != null) {
          // Keep the decision open until the original profile is available.
          check(
            uniqueWorker(p, i.worker) === w && resumeDeliveryMatches(w, i, p.messages),
            'The original message recipient changed. Review the latest delivery.',
          )
          workerAccount(c, w)
        }
        if (!t && m && m.to === w.id && m.state !== 'acted' && !m.dismissed) {
          m.failed = false
          m.attempt = null
          m.state = 'sent'
        }
      } else if (i.deliveries) {
        for (const reply of p.messages) {
          if (
            reply.to !== w.id ||
            reply.dismissed ||
            !includesDelivery(i, reply.id) ||
            reply.state !== 'sent'
          )
            continue
          reply.dismissed = true
          reply.failed = false
        }
      } else if (
        m &&
        m.to === w.id &&
        !m.dismissed &&
        (m.state === 'sent' || (m.kind === 'question' && m.state !== 'acted'))
      ) {
        m.dismissed = true
        m.failed = false
        dismissedSender = recordQuestionDismissal(p, m, live, onCommit)
      }
    }

    // A request for changes carries arbitrary feedback, including the exact
    // text "Accept result". Keep that text out of the fixed-choice namespace
    // shared by the Inbox, review receipts and catch-up history.
    i.closed = i.kind === 'review' && a.revise ? 'Changes requested · ' + answer : answer
    if (dismissedSender) interruptForDismissal(p, dismissedSender, log)
    if (i.kind === 'review') onCommit(() => reviewCodingResult(c, i, t))
    if (i.kind === 'review' && t.status === 'completed') {
      const replies = p.messages.filter((m) => m.resume === t.id)
      for (const e of replyEvents(p, replies)) log(e.worker, e.kind, e.text, e.ref, e.detail)
      const messages = mayShareResult(p, t, w, i.result, log) ? completionMessages(c, p, t, log) : []
      if (messages.length) {
        p.messages.unshift(...messages)
        onCommit(() => live.messages.unshift(...messages))
      }
    }
    if (t?.status === 'blocked' && !openIssue(p, w.id)) t.status = 'working'
    const source = a[phoneConfirmation] ? ' from paired phone' : ''
    log(w.id, 'decision', 'Resolved “' + short(i.title) + '”' + source, i.id, i.closed)
  })
}
