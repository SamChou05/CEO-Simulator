import { saveDispatch } from './turn-write.mjs'
import { RuntimeWrites } from './runtime-writes.mjs'
import { questionSource, sameQuestionSource } from './message-source.mjs'
import { peerKey, recordPeer, requestPeer } from './peer-command.mjs'
import { requestContext, saveFinding } from './context-tools.mjs'
import { QuestionTurns } from './question-turns.mjs'
import { brief, briefReceipt, updateBrief } from './project-brief.mjs'
import { checkResultUpdate, editFields, newTask } from './assignments.mjs'
import { pauseQueue } from './queue-pause.mjs'
import { sendUpdate } from './team-update.mjs'
import { writeAssignment } from './assignment-write.mjs'
import { moveQueued } from './queue-order.mjs'
import { matchesDefaults } from './project-defaults.mjs'
import { verifyFinding } from './finding-evidence.mjs'
import { withdrawMessage } from './withdraw-message.mjs'
import { sendResult } from './send-result.mjs'
import { check, required } from './validation.mjs'
import {
  nameOf,
  short,
  checkout,
  locationOf,
  team,
  messageText,
  deliveryText,
  turnContext,
  turnEntries,
} from './turn-context.mjs'
import { confirmDecision, decisionWaitReason, proposalReviewReason } from './decision-gates.mjs'
import { reviewReceipt, updateNote, migrateDecisionPrompts, decisionContinuation } from './project-notes.mjs'
import { setWorkerGoal } from './worker-goals.mjs'
import {
  availableSlots,
  checkDelegationChoice,
  checkLead,
  newWorker,
  pickActive,
  projectPreferences,
  receivesDelegation,
  workerFields,
} from './worker-profiles.mjs'
import { addChat, addReply, conversation, receiptBatches, reconcileChat } from './conversation.mjs'
import { resolveGroup } from './decisions.mjs'
import {
  deliveryBatch,
  includesDelivery,
  nextDelivery,
  resumeTask,
  retireStaleReplies,
  sent,
} from './delivery.mjs'
import { checkDeferred, deferredFor, dismissDeferred } from './deferred-messages.mjs'
import { claimPeerSteer, peerGuardIssues, prunePeerGuards, resolvePeerGuard } from './peer-guard.mjs'
import { launchMission, declineProposal } from './missions/index.mjs'
import { isScheduleAction, scheduleAction } from './missions/schedules.mjs'
import { presentScheduleVersions, reviewMissionSchedule } from './missions/schedule-review.mjs'
import { parseProposal } from './missions/proposals.mjs'
import { Planning } from './missions/planning.mjs'
import { guardPlanning } from './missions/planning-guard.mjs'
import { commitDelegation, requestDelegation } from './delegation.mjs'
import { manualLead } from './manual-delegation.mjs'
import { checkDelegation, delegationState, revokeLead, turnLead } from './delegation-policy.mjs'
import {
  isChildReview,
  owner,
  revisedDeps,
  schedule,
  task,
  terminal,
  validateDeps,
  waitForChildren,
  waiting,
} from './scheduling.mjs'
import { delegatedWait, editingPeer, pathList } from './delegation-scope.mjs'
import { dispatchHead } from './queue-head.mjs'
import { resolveTurnSettings } from './turn-settings.mjs'
import {
  applyTaskStop,
  beginStop,
  checkStopTarget,
  clearStop,
  dismissStoppedQuestions,
  heldByStop,
  rollbackStop,
  stopRecovery,
} from './stop.mjs'
import {
  closeStopReview,
  openStopReview,
  resolveStopReview,
  inspectRecovery,
  bindStopReview,
  releaseStop,
} from './stop-uncertain.mjs'
import { checkAssignmentVersion } from './assignment-version.mjs'
import { TaskChecks } from './checks/service.mjs'
import { checkPending, recoverChecks } from './checks/requirements.mjs'
import { createReaders, presentProject } from './workspace-tools.mjs'
import { commitBudget, isBudgetAction } from './usage/settings.mjs'
import {
  canStartTurn,
  hasUsageLimits,
  tagUsageMessage,
  usageEnded,
  usageEvent,
  usageGate,
  usageStarted,
} from './usage/index.mjs'
import { id, makeProject } from './store.mjs'
import { demo } from './demo.mjs'
import { createWorktree, verifyCheckout, dispatchBranches } from './git.mjs'
import {
  attemptOf,
  codeDependencies,
  endAttempt,
  observe,
  recordAttempt,
  targetIssue,
  verifyHandoff,
} from './handoffs.mjs'
import { input, options, tools, toolResult } from './codex.mjs'
import { execFileSync } from 'node:child_process'
import { realpathSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { homedir } from 'node:os'

const active = (p, key) => p.tasks.find((t) => t.worker === key && ['working', 'blocked'].includes(t.status))
const open = (p, key) => p.issues.find((i) => i.worker === key && !i.closed)
const reviewDenied = 'Finish reviewing delegated results without delegating more work.'
const reviewing = (p, w) => isChildReview(p, w.run?.task && p.tasks.find((t) => t.id === w.run.task))
function checkResume(t, a) {
  checkAssignmentVersion(t, a)
  check(['interrupted', 'failed'].includes(t.status), 'Choose an interrupted or failed assignment')
  check(
    a.expectedAttemptId === undefined || a.expectedAttemptId === (t.attempts?.at(-1)?.id ?? null),
    'This task has a newer attempt. Review it before resuming.',
  )
}

function repository(path) {
  const location = resolve(required(path, 'Repository path').replace(/^~(?=\/|$)/, homedir()))
  const git = (cwd, ...args) =>
    execFileSync('git', ['-C', cwd, ...args], {
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
      timeout: 5000,
    }).trim()
  let cwd, branch
  try {
    check(statSync(location).isDirectory(), 'Expected folder')
    cwd = realpathSync(git(location, 'rev-parse', '--show-toplevel'))
  } catch {
    throw new Error('Enter the local path of an existing Git repository.')
  }
  try {
    branch = git(cwd, 'symbolic-ref', '--short', 'HEAD')
  } catch {
    branch = git(cwd, 'rev-parse', '--short', 'HEAD')
  }
  return { cwd, branch, name: basename(cwd) }
}
export class Coordinator {
  constructor(
    store,
    client,
    changed = () => {},
    { worktreeRoot, observeCheckout = observe, terminalBusy, prepareWorktree = createWorktree } = {},
  ) {
    this.store = store
    this.client = client
    this.checks = new TaskChecks(this, { terminalBusy })
    this.readers = createReaders(client)
    this.readers.set('readRecovery', (p, a) => inspectRecovery(this, p, a))
    this.readers.set('history', (p) => this.store.history(p))
    this.readers.set('listThreads', (p) => this.listThreads(p))
    this.readers.set('reviewMissionSchedule', (p, a) => reviewMissionSchedule(p, a, this))
    this.readers.set('checkPreview', (p, a) => this.checks.preview(p, a))
    this.changed = changed
    this.loaded = new Set()
    this.contextVersions = new WeakMap()
    this.connection = 0
    this.planning = new Planning()
    this.inflight = new Map()
    this.worktreeRoot = worktreeRoot
    this.prepareWorktree = prepareWorktree
    this.observeCheckout = observeCheckout
    this.preparing = new Map()
    this.pendingTools = new Map()
    this.accepting = new WeakMap()
    this.questionTurns = new QuestionTurns()
    // Codex can reuse request IDs after reconnecting. Only the original
    // in-memory issue and turn may answer a live provider request.
    this.requests = new Map()
    this.patches = new WeakMap()
    this.archiving = new WeakSet()
    this.runtimeWrites = new RuntimeWrites(store, (p) => {
      if (!this.projects.includes(p) || this.runtimeWrites.hold(p)) return
      this.changed()
      this.pump(p)
    })
    this.projects = store.load()
    for (const p of this.projects) {
      for (const w of p.workers) if (w.run) usageEnded(p, w, null)
      if (!p.demo) {
        const recovered = recoverChecks(p)
        if (migrateDecisionPrompts(p) || recovered) this.save(p)
      }
    }
    if (!this.projects.length) this.reset()
    this.recover('The workspace restarted during this turn. Check the last changes before resuming.')
    client.on('ready', () => {
      this.connectionError = ''
      for (const p of this.projects) this.runtimeWrites.retry(p)
      this.changed()
      this.projects.forEach((p) => this.pump(p))
    })
    client.on('offline', (reason) => {
      this.connectionError = reason
      this.connection++
      this.planning.clear()
      this.loaded.clear()
      this.recover(reason)
      this.changed()
    })
    client.on('event', (pkt) => this.route(pkt))
    client.on('request', (pkt) => this.route(pkt))
  }
  // A fast server may emit several notifications in the same stdout chunk
  // as turn/start. Associate them only after Codex confirms the turn ID.
  route(packet) {
    const { w } = this.find(packet.params?.threadId)
    const pending = this.accepting.get(w?.run)
    if (
      pending &&
      (packet.params?.turnId || packet.params?.turn?.id || packet.method === 'serverRequest/resolved')
    ) {
      pending.push(packet)
      return
    }
    if (packet.id == null) this.onEvent(packet)
    else this.onRequest(packet)
  }
  reset() {
    const p = demo()
    this.projects = [p, ...this.projects.filter((x) => !x.demo)]
    this.store.save(p, [...p.events].reverse(), true)
    this.changed()
    return p.id
  }
  modelCatalog() {
    return { models: this.client.models, defaultModel: this.client.accountDefault }
  }
  snapshot() {
    const catalog = this.modelCatalog()
    return {
      online: this.client.online,
      signedIn: this.client.signedIn,
      error: this.connectionError,
      ...catalog,
      projects: this.projects.map((p) =>
        presentScheduleVersions(
          presentProject(
            this.runtimeWrites.hold(p) ? { ...p, storageHold: this.runtimeWrites.hold(p) } : p,
            catalog,
            (w) =>
              (p.demo || (this.client.online && this.client.signedIn)) &&
              !this.archiving.has(w) &&
              !this.checks.busy(checkout(p, w)),
          ),
          catalog,
        ),
      ),
    }
  }
  persist(p, events = [], observed = false) {
    prunePeerGuards(p)
    schedule(p)
    for (const e of events) p.events.unshift(e)
    p.events = p.events.slice(0, 200)
    this.runtimeWrites.commit(p, events, observed)
  }
  observe(p, ...events) {
    this.persist(p, events, true)
    this.changed()
  }
  activity(p, worker, kind, text, ref, detail, usage) {
    this.observe(p, { id: id(), at: Date.now(), worker, kind, text, ref, detail, ...(usage && { usage }) })
  }
  save(p, ...events) {
    this.persist(p, events)
    this.changed()
  }
  log(p, worker, kind, text, ref, detail, usage) {
    this.save(p, { id: id(), at: Date.now(), worker, kind, text, ref, detail, ...(usage && { usage }) })
  }
  recover(why) {
    this.requests.clear()
    for (const p of this.projects.filter((p) => !p.demo)) {
      const stale = p.issues.filter((i) => !i.closed && i.request != null)
      for (const i of stale) i.closed = 'Expired'
      // Older records can have a finished turn with an unanswered provider
      // request. Prompt for review instead of rerunning or leaving it blocked.
      for (const i of stale) {
        const w = p.workers.find((x) => x.id === i.worker)
        const t = p.tasks.find((x) => x.id === i.task && x.worker === i.worker)
        if (!w || w.run || t?.status !== 'blocked' || p.issues.some((x) => x.task === t.id && !x.closed))
          continue
        t.status = 'interrupted'
        const review = {
          id: id(),
          worker: w.id,
          task: t.id,
          kind: 'interrupted',
          title: 'Request expired after the turn ended',
          reason: 'Check the conversation and changes before resuming. The work may already be complete.',
          at: Date.now(),
        }
        p.issues.unshift(review)
        this.activity(p, w.id, 'issue', review.title, review.id, review.reason)
      }
      if (stale.length) this.observe(p)
      for (const w of p.workers) {
        // If a sender stopped before its question was submitted, keep a
        // single recovery decision on the sender, regardless of worker order.
        const reserved =
          w.run?.reservingQuestion &&
          p.messages.find(
            (m) => m.id === w.run.delivery && m.attempt === w.run.key && (m.dismissed || heldByStop(p, m)),
          )
        if (w.run?.checking || reserved) {
          // Both reservations precede turn/start. There is no turn to replay.
          if (reserved) delete reserved.attempt
          w.run = null
          this.observe(p)
        } else if (w.run) this.fail(p, w, why, 'interrupted')
      }
      this.repairReplies(p)
      this.recoverDeliveries(p)
    }
  }
  fail(p, w, reason, status = 'failed') {
    const r = w.run
    if (!r) return
    let releasedDelegation = false
    const uncertain = closeStopReview(p, r, 'Moved to recovery')
    // A guard interrupt is distinct from a user's cancellation or move.
    if (r.planningStop && r.stop === 'interrupt' && !r.move) clearStop(r)
    if (r.planningFailure) reason = [r.planningFailure, reason].filter(Boolean).join(' ')
    const review = stopRecovery(p, w, r, reason)
    if (review.stop) bindStopReview(review, w, r)
    this.patches.delete(w)
    this.loaded.delete(w.codex)
    this.expireRequests(w)
    if (r.task) {
      const t = task(p, r.task)
      releasedDelegation = !!t.files && (!!t.parent || p.tasks.some((x) => x.parent === t.id))
      // Disconnect can win the race with bind/checkout observation. Record
      // the reserved attempt so an older Resume cannot release this one.
      // No turn was submitted, so do not reserve usage or invent a turn ID.
      if (!r.checking && !r.turn && typeof r.key === 'string' && r.key && !attemptOf(p, r)) {
        const attempt = recordAttempt(p, w, r, t, { error: reason })
        if (r.planning) attempt.planning = true
        if (r.deliveries) attempt.deliveries = r.deliveries
      }
      if (attemptOf(p, r)?.dismissedQuestion) waitForChildren(p, t)
      t.status = status
    }
    usageEnded(p, w)
    endAttempt(p, r, status, review.reason)
    for (const m of p.messages.filter((m) => m.attempt === r.key && m.state === 'sent' && !m.dismissed)) {
      m.failed = true
      if (!includesDelivery(r, m.id)) this.failedDelivery(p, w, m, reason)
    }
    clearStop(r)
    w.run = null
    const i = {
      id: id(),
      worker: w.id,
      task: r.task,
      kind: status,
      ...review,
      title:
        status === 'failed' ? 'Turn failed' : uncertain ? 'Review the previous turn' : 'Turn interrupted',
      at: Date.now(),
      message: r.delivery,
    }
    if (r.deliveries) {
      i.deliveries = r.deliveries
      if (!r.turn)
        i.reason +=
          ' Delivery of ' +
          r.deliveries.length +
          ' replies was not confirmed. Check the conversation before retrying them together.'
    }
    p.issues.unshift(i)
    this.escalateUnanswered(p, w, r)
    this.activity(p, w.id, 'issue', i.title, i.id, review.reason)
    if ((releasedDelegation || r.checking || hasUsageLimits(p)) && this.client.online)
      queueMicrotask(() => this.pump(p))
  }
  repairReplies(p, candidates) {
    const retired = retireStaleReplies(p, candidates)
    if (!retired.length) return
    const events = retired.map((m) => ({
      id: id(),
      at: Date.now(),
      worker: m.to,
      kind: 'message',
      text: 'Retired a reply to an unavailable assignment',
      ref: m.id,
      detail: m.dismissReason,
    }))
    this.observe(p, ...events)
  }
  recoverDeliveries(p) {
    // A turn may finish before its steer acknowledgement. After disconnect
    // there is no live run left to fail, and retrying could deliver twice.
    for (const m of p.messages) {
      if (m.state !== 'sent' || !m.attempt || m.dismissed) continue
      const recipient = p.workers.find((w) => w.id === m.to)
      if (!recipient || recipient.run?.key === m.attempt) continue
      this.failedDelivery(
        p,
        recipient,
        m,
        'Delivery was not confirmed. ' +
          recipient.name +
          ' may already have received this ' +
          m.kind +
          '. Check the thread before choosing Resume to send it again.',
      )
    }
  }
  failedDelivery(p, w, m, reason) {
    if (p.issues.some((i) => !i.closed && includesDelivery(i, m.id))) return
    m.failed = true
    const i = {
      id: id(),
      worker: w.id,
      kind: 'delivery',
      title: 'Confirm message delivery',
      reason,
      message: m.id,
      at: Date.now(),
    }
    p.issues.unshift(i)
    this.activity(p, w.id, 'issue', i.title, i.id)
  }
  pick(p, key) {
    return pickActive(p, key, this.archiving)
  }
  createTask(p, a) {
    if (a.parent || a.expectedParentAttempt !== undefined) {
      const parent = p.tasks.find((t) => t.id === a.parent)
      const lead = manualLead(p, parent)
      check(
        lead && (a.expectedParentAttempt === undefined || a.expectedParentAttempt === lead.run?.key),
        'The lead’s turn changed or is ending. Reopen Delegate task on the active assignment.',
      )
    }
    const w = this.pick(p, a.worker)
    const t = newTask(p, w, a)
    writeAssignment(this, p, a, t)
    this.pump(p)
    return t.id
  }
  post(p, a, from, createdByUser = false, ticket) {
    if (a.key && p.messages.some((m) => m.id === a.key)) return a.key
    const to = this.pick(p, a.to)
    check(to.id !== from, 'Choose another thread')
    const text = required(a.text)
    const kind = check(['message', 'question', 'handoff'].includes(a.kind) && a.kind, 'Invalid message type')
    checkDeferred(p, to.id, a)
    const asking = kind === 'question' && from ? questionSource(p, from) : undefined
    if (asking && createdByUser) {
      check(
        a.from === from && a.to === to.id && sameQuestionSource(a.expectedSource, asking),
        'The sender’s assignment or turn changed. Review the current sender before asking.',
      )
    }
    const origin = createdByUser && a.task && kind === 'handoff' ? task(p, a.task) : null
    if (origin)
      check(
        origin.worker === from && origin.status === 'completed',
        'Choose a completed task owned by the sender',
      )
    let source
    if (a.replyTo) {
      check(kind !== 'question', 'Answer first with a message before asking a follow-up question')
      source = check(
        p.messages.find(
          (m) =>
            m.id === a.replyTo &&
            m.kind === 'question' &&
            m.from === to.id &&
            m.to === from &&
            !m.dismissed &&
            m.state === 'received',
        ),
        'Question is not open',
      )
    } else if (kind === 'question') {
      const seen = new Set()
      const reaches = (k) => {
        if (k === from) return true
        if (seen.has(k)) return false
        seen.add(k)
        return waiting(p, k).some((q) => reaches(q.to))
      }
      check(!reaches(to.id), 'This would create a circular wait. Reply to the existing question first.')
    }
    const m = {
      id: a.key || id(),
      from,
      to: to.id,
      kind,
      text,
      files: a.files || '',
      remaining: a.remaining || '',
      at: Date.now(),
      state: 'sent',
      task: origin?.id || (from && (kind === 'question' ? (asking?.task ?? undefined) : active(p, from)?.id)),
      replyTo: source?.id,
      resume: source?.task,
      createdByUser,
    }
    // m.attempt belongs to the recipient and can change on delivery retries.
    if (asking?.task && asking.run) m.senderAttempt = asking.run
    if (ticket && !source && kind !== 'question' && !a.defer) m.peerSent = true
    if (a.defer) m.defer = true
    tagUsageMessage(p, m)
    recordPeer(this, p, ticket, {
      send: m,
      source,
      result: text,
      byUser: createdByUser,
      notice: {
        worker: from,
        kind,
        text: m.defer
          ? 'Queued a ' + kind + ' for ' + to.name + '’s next assignment'
          : { message: 'Sent a message to ', question: 'Asked ', handoff: 'Handed off to ' }[kind] + to.name,
        ref: m.id,
        detail: m.files,
      },
    })
    if (m.resume) this.repairReplies(p, [m])
    if (!m.defer) this.pump(p)
    return m.id
  }
  ack(p, worker, key, result, actedByUser = false, ticket) {
    const m = check(
      p.messages.find((m) => m.id === key && m.to === worker && m.state === 'received'),
      'Message is not awaiting action by this thread',
    )
    recordPeer(this, p, ticket, {
      source: m,
      result: required(result),
      byUser: actedByUser,
      notice: {
        worker,
        kind: 'message',
        text: 'Acted on a ' + m.kind + ' from ' + nameOf(p, m.from),
        ref: m.id,
      },
    })
  }
  config(p, w) {
    const settings = resolveTurnSettings(p, w, this.modelCatalog())
    return { cwd: checkout(p, w), ...settings }
  }
  async bind(p, w) {
    // A loaded Codex thread can outlive a branch switch or a removed checkout.
    const branches = dispatchBranches(p.cwd, checkout(p, w))
    let changed = false
    for (const location of [p, ...p.workers]) {
      const branch = branches.get(location.cwd)
      if (!branch || location.branch === branch) continue
      location.branch = branch
      changed = true
    }
    if (changed) this.save(p)
    if (w.codex && this.loaded.has(w.codex)) return
    const { cwd, model } = this.config(p, w)
    const config = { ...options(cwd), model }
    const connection = this.connection
    const response = w.codex
      ? await this.client.rpc('thread/resume', { ...config, threadId: w.codex, excludeTurns: true })
      : await this.client.rpc('thread/start', { ...config, dynamicTools: tools })
    check(connection === this.connection, 'The Codex connection changed while opening this thread.')
    const { thread } = response
    check(
      thread?.id && (!w.codex || thread.id === w.codex),
      'Codex returned a different thread while reconnecting.',
    )
    check(thread.status?.type !== 'active', 'This thread is busy in another session.')
    this.planning.capture(thread.id, response)
    if (!w.codex) w.managedDelegation = true
    w.codex = thread.id
    this.loaded.add(w.codex)
    this.save(p)
  }
  async conversation(threadId, batches) {
    return conversation(await this.client.history(threadId), batches)
  }
  async sync(p, w) {
    const messages = await this.conversation(w.codex, receiptBatches(p, w))
    if (messages.length && !w.run) {
      w.chat = reconcileChat(p, w, messages)
      this.save(p)
    }
  }
  pump(p) {
    if (p.paused) return
    for (const w of p.workers) {
      if (this.runtimeWrites.hold(p)) return
      if (
        w.queuePaused ||
        w.archived ||
        this.archiving.has(w) ||
        open(p, w.id) ||
        this.checks.busy(checkout(p, w))
      )
        continue
      const m = nextDelivery(p, w.id, { steerOnly: !!w.run })
      if (w.run) {
        // A reply resumes its own assignment. Never steer it into another
        // task that took the slot while the original assignment was waiting.
        // Planning turns cannot act on a peer message or answer its question.
        if (m?.resume || w.run.planning) continue
        if (m && w.run.turn && !w.run.stop && !w.run.steering && !w.run.finishing)
          this.steer(p, w, messageText(p, m), m).catch(() => {})
        continue
      }
      if (p.demo) {
        for (const note of sent(p, w.id).reverse()) if (!note.defer) this.received(p, w, note)
      }
      if (active(p, w.id)) continue
      const head = dispatchHead(p, w, m, this.client.online && this.client.signedIn)
      if (!head) continue
      const { task: t, delivery, issue } = head
      if (issue) {
        if (issue.kind === 'overlap') t.status = 'blocked'
        const i = { id: id(), worker: w.id, task: t.id, at: Date.now(), ...issue }
        p.issues.unshift(i)
        this.activity(p, w.id, 'issue', i.title, i.id)
        continue
      }
      const hold = usageGate(p, w, t, delivery)
      if (hold) {
        if (hold.escalate)
          this.activity(
            p,
            w.id,
            'warning',
            'Budget decision needed in Usage',
            hold.task || hold.message,
            hold.reason,
            { action: 'hold', root: hold.root },
          )
        else if (hold.changed) this.observe(p)
        continue
      }
      if (p.demo) {
        usageStarted(p, w, { demoTask: t })
        t.status = 'working'
        addChat(w, 'user', t.title)
        const deferred = deferredFor(p, w.id)
        if (deferred.length) this.received(p, w, ...deferred)
        this.log(p, w.id, 'task', 'Started “' + short(t.title) + '”', t.id)
        continue
      }
      this.start(p, w, t, delivery)
    }
  }
  context(p, w, t, deferred = []) {
    return turnContext(p, w, t, deferred, () => this.slots(p))
  }
  deferStart(p, w, t, messages, reason) {
    w.run = null
    for (const m of messages) delete m.attempt
    if (t) {
      t.status = 'queued'
      t.waitReason = reason
    }
    if (reason) this.activity(p, w.id, 'task', 'Waiting for code in this checkout', t.id, reason)
    else this.observe(p)
    this.pump(p)
  }
  async start(p, w, t, m) {
    const messages = deliveryBatch(p, m)
    const r = (w.run = { key: id(), task: t?.id, delivery: m?.id })
    if (t?.planOnly) r.planning = true
    if (messages.length > 1) r.deliveries = Object.freeze(messages.map((item) => item.id))
    const cwd = checkout(p, w)
    if (t?.codeDeps?.length || t?.requireCheck) r.checking = true
    else {
      if (t) t.status = 'working'
      for (const item of messages) item.attempt = r.key
    }
    const text = m ? deliveryText(p, messages) : t.title
    if (m?.kind === 'question' && m.task) r.reservingQuestion = true
    this.questionTurns.begin(r, messages, text)
    // A late steering failure may open a review on this worker, or a
    // sender may stop while its question is reserved but not yet sent.
    const blocked = () =>
      this.runtimeWrites.hold(p) ||
      p.paused ||
      w.queuePaused ||
      !this.client.online ||
      !this.client.signedIn ||
      open(p, w.id) ||
      messages.some((item) => item.dismissed || heldByStop(p, item))
    try {
      saveDispatch(this, p, w)
      const proof = t?.codeDeps?.length && (await verifyHandoff(p, t, cwd))
      if (w.run !== r) return
      if (proof?.reason || blocked()) return this.deferStart(p, w, t, messages, proof?.reason)
      const fresh = !w.codex
      await this.bind(p, w)
      if (w.run !== r) return
      if (blocked()) return this.deferStart(p, w, t, messages)
      const before = await this.observeCheckout(cwd)
      if (w.run !== r) return
      const checked = t?.requireCheck ? await this.checks.verify(p, t, cwd) : undefined
      if (w.run !== r) return
      if (checked && (checked.reason || before.dirty !== false || before.revision !== checked.revision)) {
        t.checkReason = checked.reason || 'The checkout changed before dispatch. Run the check again.'
        return this.deferStart(p, w, t, messages)
      }
      // Recheck after checkout verification, before spending usage or submitting.
      if (
        blocked() ||
        (t?.decisionRefs?.length && decisionWaitReason(p, t)) ||
        delegatedWait(p, w, t) ||
        !canStartTurn(p, w)
      )
        return this.deferStart(p, w, t, messages)
      if (r.checking) {
        const reason = proof && targetIssue(before, proof.target)
        if (reason) return this.deferStart(p, w, t, messages, reason)
        delete r.checking
        t.status = 'working'
        for (const item of messages) item.attempt = r.key
      }
      check(!r.planning || w.lead, 'The project lead changed. Reassign this plan to the current lead.')
      const policy = this.planning.forTurn(w.codex, t)
      const attempt = recordAttempt(p, w, r, t || m, before, proof?.verified)
      if (r.planning) attempt.planning = true
      if (checked) attempt.checkRunId = checked.id
      if (r.deliveries) attempt.deliveries = r.deliveries
      // Resolve once after binding. The durable attempt, live run and RPC
      // must agree even if preferences change before Codex confirms the turn.
      const { cwd: turnCwd, ...settings } = this.config(p, w)
      if (t?.decisionRefs?.length) attempt.decisionRefs = t.decisionRefs.map((ref) => ({ ...ref }))
      attempt.settings = Object.freeze(settings)
      r.settings = attempt.settings
      if (w.goal?.text) {
        attempt.goal = Object.freeze({ ...w.goal })
        r.goal = attempt.goal
      }
      const deferred = t && !r.planning ? deferredFor(p, w.id) : []
      // Bind the role to the same turn whose instructions Codex receives,
      // before awaiting turn/start or accepting buffered tool calls.
      if (t && w.lead && !r.planning) r.leadGrant = true
      const extra = this.context(p, w, t, deferred)
      // Keep references out of developer instructions, chat and peer receipts.
      // Validate all channels before reserving deliveries or charging usage.
      const additionalContext = turnEntries(p, w, t, deferred, extra, this.contextVersions.get(w))
      attempt.brief = briefReceipt(p)
      delete r.reservingQuestion
      saveDispatch(this, p, w, { fresh, attempt, deferred })
      const pending = []
      this.accepting.set(r, pending)
      const { turn } = await this.client.rpc('turn/start', {
        threadId: w.codex,
        input: input(text),
        clientUserMessageId: r.key,
        cwd: turnCwd,
        ...settings,
        ...policy,
        additionalContext,
      })
      if (w.run !== r) return
      check(turn?.id, 'Codex did not confirm the turn.')
      this.planning.accepted(w.codex, t, policy)
      r.turn = turn.id
      attempt.turn = turn.id
      this.accepting.delete(r)
      if (!m) addChat(w, 'user', t.continuation ? t.continuation + '\n' + text : text, r.key)
      if (m || deferred.length) this.received(p, w, ...messages, ...deferred)
      if (!m) this.activity(p, w.id, 'task', 'Started “' + short(text) + '”', t.id)
      if (!w.imported) this.client.rpc('thread/name/set', { threadId: w.codex, name: w.name }).catch(() => {})
      if (r.planning) guardPlanning(this, p, w, pending)
      for (const packet of pending) this.route(packet)
      this.pump(p)
    } catch (err) {
      if (w.run !== r) return
      const attempt = attemptOf(p, r) || recordAttempt(p, w, r, t || m, { error: err.message })
      if (r.deliveries) attempt.deliveries = r.deliveries
      for (const item of messages) item.attempt = r.key
      this.fail(p, w, err.message)
    }
  }
  received(p, w, ...messages) {
    // Persist receipts together so a crash cannot split one confirmed turn.
    const at = Date.now()
    const receipts = messages.map((m) => {
      m.state = 'received'
      m.receivedAt = at
      addChat(w, 'peer', messageText(p, m), m.id, at)
      const text = 'Received a ' + m.kind + ' from ' + nameOf(p, m.from)
      return { id: id(), at, worker: w.id, kind: 'message', text, ref: m.id }
    })
    this.observe(p, ...receipts)
  }
  async steer(p, w, text, m) {
    const r = w.run
    check(!r?.planningFailure, r?.planningFailure)
    check(
      r?.turn && !r.stop && !r.steering && !r.finishing,
      'Wait for the current request to finish connecting',
    )
    const hold = claimPeerSteer(p, m)
    if (hold) {
      this.log(p, w.id, 'message', hold.title, hold.message, hold.reason)
      // The oldest message just became ineligible. Other senders and direct
      // interventions behind it can still reach this turn.
      queueMicrotask(() => this.pump(p))
      return
    }
    this.questionTurns.steer(r)
    r.steering = true
    if (m) m.attempt = r.key
    this.save(p)
    try {
      await this.client.rpc('turn/steer', { threadId: w.codex, expectedTurnId: r.turn, input: input(text) })
      if (m) {
        if (m.attempt !== r.key || m.failed || m.dismissed || m.state !== 'sent') return
        this.received(p, w, m)
        // turn/completed can arrive before the steering acknowledgement.
        // In that order the normal end-of-turn check saw only a sent message.
        if (w.run !== r) this.escalateUnanswered(p, w, r)
      } else {
        addChat(w, 'user', text)
        this.activity(p, w.id, 'steer', 'Updated direction', null, short(text))
      }
    } catch (err) {
      if (m && m.attempt === r.key && !m.dismissed && m.state === 'sent')
        this.failedDelivery(p, w, m, err.message)
      throw err
    } finally {
      r.steering = false
      this.observe(p)
      this.pump(p)
    }
  }
  find(remote) {
    for (const p of this.projects) {
      const w = p.workers.find((w) => remote && w.codex === remote)
      if (w) return { p, w }
    }
    return {}
  }
  slots(p) {
    return availableSlots(p, this.preparing.get(p)?.size || 0)
  }
  agent(p, w, tool, a, request, ticket) {
    check(!w.run?.stop, 'This turn is stopping.')
    const planning = w.run?.planning
    check(!planning || tool === 'relay_team', 'Only relay_team is available while drafting a mission.')
    if (tool === 'relay_team')
      return {
        team: team(p, planning),
        ...delegationState(p, w, w.run?.task && task(p, w.run.task), () => this.slots(p)),
        brief: brief(p),
        findings: p.notes
          .filter((n) => !n.withdrawn)
          .slice(0, 10)
          .map(({ history, ...current }) => current),
      }
    if (tool === 'relay_note') return saveFinding(this, p, w, a, ticket)
    if (tool === 'relay_decide') {
      this.ask(
        p,
        w,
        {
          kind: 'question',
          title: required(a.question),
          reason: required(a.reason),
          recommendation: a.recommendation,
          request,
          method: 'relay',
        },
        ticket,
      )
      return null
    }
    if (tool === 'relay_send') {
      check(
        a.kind !== 'question' || w.run?.task,
        'Ask follow-up questions inside an assignment. Otherwise share findings or reply.',
      )
      check(a.key === undefined, 'Relay assigns the message ID.')
      return { message: this.post(p, a, w.id, false, ticket) }
    }
    if (tool === 'relay_ack') {
      check(
        !p.messages.some((m) => m.kind === 'question' && m.from && m.id === a.id),
        'Use relay_send with replyTo to answer the question',
      )
      this.ack(p, w.id, a.id, a.result, false, ticket)
      return { acted: true }
    }
    if (tool === 'relay_delegate') {
      check(w.lead && w.run?.task, 'Only the lead can delegate during an assignment')
      const run = w.run
      // Imported threads can request a final-line action inside finish(). A
      // regular tool call still pending when its turn ends has no such grant.
      const finalLine = w.imported && run.finishing && request == null
      const name = required(a.to, 'Recipient')
      const targets = p.workers.filter((x) => !x.archived && x.name.toLowerCase() === name.toLowerCase())
      const authorize = () => {
        check(
          w.run === run && !run.stop && (!run.finishing || finalLine) && turnLead(w),
          'Delegation is no longer active',
        )
        const parent = task(p, run.task)
        check(!isChildReview(p, parent), reviewDenied)
        check(
          parent.worker === w.id && parent.status === 'working' && !parent.planOnly,
          'Choose an active lead assignment',
        )
        checkDelegation(p, parent, !targets.length)
      }
      authorize()
      const goal = required(a.goal, 'Goal')
      check(
        a.requireCode === undefined || typeof a.requireCode === 'boolean',
        'requireCode must be a boolean',
      )
      if (a.requireCode) required(a.after, 'Prerequisite task ID')
      const deps = validateDeps(p, a.after ? [a.after] : [], run.task)
      const codeDeps = codeDependencies(p, deps, a.requireCode ? deps : [])
      const delegate = (target, fresh = false) => {
        check(target !== w, 'Delegate to another thread')
        check(!this.archiving.has(target), 'Choose an active thread')
        // Check the resolved recipient. Treating an opt-out as a missing
        // name could mistakenly spend a slot on a new worker.
        check(!p.workers.some((x) => x !== target && x.id === target.id), 'Choose an unambiguous worker.')
        check(
          receivesDelegation(target),
          '“' +
            short(target.name) +
            '” does not accept assignments from the lead. Check relay_team for another agent with receiveDelegation enabled.',
        )
        check(
          !p.tasks.some((t) => t.worker === target.id && !terminal(t) && t.title === goal),
          'Already assigned',
        )
        return commitDelegation(
          this,
          p,
          target,
          {
            worker: target.id,
            title: goal,
            context: a.context,
            expected: a.expected,
            files: a.files,
            deps,
            codeDeps,
            parent: run.task,
          },
          fresh,
          ticket,
        )
      }
      check(targets.length <= 1, 'Choose an unambiguous worker name.')
      if (targets.length) return delegate(targets[0])
      check(this.slots(p) > 0, 'Choose an existing worker. There are no authorized slots for a new worker.')
      const fields = { name, role: required(a.role, 'New worker role') }
      const register = (worktree) => {
        authorize()
        // This request reserved a slot. Recheck the latest capacity, name
        // and prerequisite graph before committing either object.
        check(p.workers.filter((x) => !x.archived).length < p.workerLimit, 'No worker slot remains.')
        return delegate(newWorker(p, fields, this.modelCatalog(), worktree), true)
      }
      return p.isolated && !p.demo ? this.isolatedWorker(p, fields, register) : register()
    }
    throw new Error('Unsupported Relay tool')
  }
  ask(p, w, data, ticket) {
    const t = active(p, w.id)
    if (t) t.status = 'blocked'
    const i = { ...data, worker: w.id, task: t?.id, id: id(), at: Date.now() }
    if (ticket) {
      i.op = ticket.op
      p.calls[i.op] = { signature: ticket.signature, run: w.run.key, issue: i.id }
    }
    if (i.request != null)
      this.requests.set(i.request, { issue: i, w, run: w.run, turn: w.run.turn, thread: w.codex })
    p.issues.unshift(i)
    this.activity(p, w.id, 'issue', i.title, i.id)
  }
  expireRequests(w) {
    for (const [request, live] of this.requests) {
      if (live.w !== w) continue
      live.issue.closed = 'Expired'
      this.requests.delete(request)
    }
  }
  answerRequest(w, i, result) {
    const live = this.requests.get(i.request)
    check(
      live?.issue === i &&
        live.w === w &&
        live.thread === w.codex &&
        live.run === w.run &&
        live.turn === w.run?.turn &&
        !w.run.stop &&
        !w.run.finishing &&
        this.client.online,
      'This request is no longer active. Review the current turn.',
    )
    this.client.answer(i.request, result)
    this.requests.delete(i.request)
  }
  async onRequest({ method, id: request, params: q }) {
    const { p, w } = this.find(q?.threadId)
    const respond = (result) => this.client.answer(request, result)
    const reject = (message) => this.client.send({ id: request, error: { code: -32601, message } })
    if (this.requests.has(request)) return
    if (method === 'mcpServer/elicitation/request')
      return respond({ action: 'decline', content: null, _meta: null })
    if (!w?.run?.turn || w.run.finishing || w.run.turn !== q.turnId) return reject('No matching active turn')
    // A late question could otherwise lose its assignment and wake a cancelled worker.
    if (w.run.stop || w.run.planningFailure) return reject('This turn is stopping.')
    if (w.run.planning) {
      // Check before consulting the tool call cache. An earlier turn may
      // have been authorized to mutate state or request wider permissions.
      if (method !== 'item/tool/call')
        return reject('Planning cannot request input or additional permissions.')
      if (q.tool !== 'relay_team')
        return respond(toolResult('Only relay_team is available during planning.', false))
    }
    if (method === 'item/tool/call') {
      if (q.tool === 'relay_team') return requestContext(this, p, w, q, request)
      if (typeof q.callId !== 'string' || !q.callId.trim())
        return respond(toolResult('Missing tool call ID.', false))
      const delegate = 'delegate:' + JSON.stringify([w.id, w.run.task, q.callId])
      if (
        q.tool !== 'relay_delegate' &&
        (p.calls[delegate] || this.pendingTools.has(JSON.stringify([p.id, delegate])))
      )
        return respond(toolResult('A delegation already used this call ID.', false))
      if (q.tool === 'relay_send' || q.tool === 'relay_ack') return requestPeer(this, p, w, q, request)
      if (p.calls[peerKey(w, q.callId)])
        return respond(toolResult('Another peer command already used this call ID.', false))
      if (q.tool === 'relay_delegate') {
        if (reviewing(p, w)) return respond(toolResult(reviewDenied, false))
        return requestDelegation(this, p, w, q, request)
      }
      return requestContext(this, p, w, q, request)
    }
    if (method === 'item/tool/requestUserInput') {
      if (q.questions.some((x) => x.isSecret)) return reject('Do not enter secrets in Relay.')
      return this.ask(p, w, {
        method,
        request,
        kind: 'input',
        title: q.questions[0].question,
        questions: q.questions,
      })
    }
    if (
      [
        'item/commandExecution/requestApproval',
        'item/fileChange/requestApproval',
        'item/permissions/requestApproval',
      ].includes(method)
    ) {
      const patch = this.patches.get(w)?.get(q.itemId)
      const reason = [
        q.reason,
        q.command,
        q.cwd,
        q.grantRoot && 'Requested root: ' + q.grantRoot,
        JSON.stringify(q.permissions || q.additionalPermissions || q.networkApprovalContext, null, 2),
        patch,
      ]
        .filter(Boolean)
        .join('\n')
      return this.ask(p, w, {
        method,
        request,
        kind: 'permission',
        title: q.command
          ? 'Allow this command?'
          : q.permissions
            ? 'Grant these permissions for this turn?'
            : 'Allow these file changes?',
        reason: reason || 'Codex needs permission to continue.',
        permissions: q.permissions,
      })
    }
    reject('Request unavailable in Relay')
  }
  onEvent(packet) {
    const { method, params: q } = packet
    const { p, w } = this.find(q?.threadId)
    if (method === 'thread/tokenUsage/updated') {
      if (usageEvent(p, w, { method, params: q })) this.observe(p)
      return
    }
    // The CLI can keep its source cache after removing the corresponding
    // history. Republish even unchanged groups on this worker's next turn.
    if (w && method === 'item/completed' && q.item?.type === 'contextCompaction') {
      this.contextVersions.set(w, (this.contextVersions.get(w) ?? 0) + 1)
      return
    }
    if (method === 'thread/closed') {
      this.loaded.delete(q.threadId)
      if (w?.run) this.fail(p, w, 'The Codex thread closed unexpectedly.', 'interrupted')
      return
    }
    if (
      w?.run?.planning &&
      !w.run.planningFailure &&
      (w.run.turn || this.accepting.has(w.run)) &&
      (method === 'thread/settings/updated' || method === 'item/completed')
    )
      guardPlanning(this, p, w, [packet])
    if (!w?.run?.turn || w.run.finishing) return
    const r = w.run
    if (r.turn && (q.turnId || q.turn?.id) && r.turn !== (q.turnId || q.turn?.id)) return
    if (method === 'serverRequest/resolved') {
      for (const ticket of this.pendingTools.values())
        if (ticket.run === r && ticket.requests.delete(q.requestId)) return
      const live = this.requests.get(q.requestId)
      if (!live || live.w !== w || live.run !== r || live.turn !== r.turn) return
      this.requests.delete(q.requestId)
      const i = live.issue
      const replacement = [...this.requests].find(([, value]) => value === live)
      if (replacement) {
        if (i.request === q.requestId) {
          i.request = replacement[0]
          this.observe(p)
        }
        return
      }
      i.closed = 'Resolved by Codex'
      const t = i.task && task(p, i.task)
      if (t?.status === 'blocked' && !open(p, w.id)) t.status = 'working'
      this.activity(p, w.id, 'decision', 'Codex resolved “' + short(i.title) + '”', i.id)
      this.pump(p)
      return
    }
    if (method === 'turn/started') {
      r.turn = q.turn.id
      this.observe(p)
    }
    if (method === 'item/agentMessage/delta') {
      if (r.planning) r.planningMessage = q.itemId
      addReply(w, q.itemId, q.delta, { delta: true, planning: r.planning })
      this.changed()
    }
    if (method === 'item/started' || method === 'item/completed') {
      const it = q.item
      this.questionTurns.observe(r, it, method === 'item/completed')
      if (it.type === 'agentMessage' && method === 'item/completed') {
        addReply(w, it.id, it.text, { planning: r.planning, phase: it.phase })
        r.output = it.text
        if (r.planning) {
          r.finalAnswer = it.phase === 'final_answer'
          r.planningMessage = r.finalAnswer ? it.id : undefined
        }
        this.activity(
          p,
          w.id,
          'reply',
          r.finalAnswer ? 'Returned a mission draft for validation' : short(it.text),
          it.id,
        )
      }
      if (it.type === 'commandExecution') {
        if (method === 'item/started') this.activity(p, w.id, 'command', 'Running command', it.id, it.command)
        else
          this.activity(
            p,
            w.id,
            'command',
            it.exitCode === 0 ? 'Command finished' : 'Command ' + it.status,
            it.id,
            it.command + '\n' + (it.aggregatedOutput || '').slice(-3000),
          )
      }
      if (it.type === 'fileChange') {
        const files = (it.changes ?? []).map((x) => x.path)
        if (method === 'item/started') {
          if (!this.patches.has(w)) this.patches.set(w, new Map())
          this.patches
            .get(w)
            .set(it.id, it.changes.map((change) => [change.path, change.diff].join('\n')).join('\n'))
        } else this.patches.get(w)?.delete(it.id)
        this.activity(
          p,
          w.id,
          'file',
          method === 'item/started' ? 'Editing files' : 'File change ' + it.status,
          it.id,
          files.join('\n'),
        )
        if (!r.planning && r.task && method === 'item/started') {
          const t = task(p, r.task)
          const scopes = new Set(pathList(t.files))
          files.forEach((f) => scopes.add(f.replace(checkout(p, w) + '/', '')))
          t.files = [...scopes].join(', ')
          const peer = editingPeer(p, w, t, [...scopes], this.accepting)
          if (peer && !t.warned) {
            t.warned = true
            const warning =
              'Shared edits with ' +
              nameOf(p, peer.worker) +
              ' in ' +
              peer.files +
              '. Coordinate before continuing.'
            this.activity(p, w.id, 'warning', warning, t.id)
            this.post(
              p,
              {
                kind: 'message',
                to: peer.worker,
                text:
                  'Potential overlapping edits by ' + w.name + ' in ' + t.files + '. Check before editing.',
              },
              w.id,
            )
            this.steer(p, w, warning).catch(() => {})
          }
        }
      }
    }
    if (method === 'turn/completed') this.finish(p, w, q.turn)
  }
  recordQuestionDismissal(p, m) {
    if (m.kind !== 'question' || !m.task || m.state === 'acted') return
    const t = p.tasks.find((t) => t.id === m.task && t.worker === m.from)
    if (!t) return
    // Never bind an old question to a newer turn. Legacy questions have
    // no sender attempt and retain only the existing waiting-task behavior.
    if (!m.senderAttempt) return t.status === 'waiting' ? t : undefined
    const attempt = t.attempts?.at(-1)
    if (attempt?.id !== m.senderAttempt || attempt.worker !== m.from) return
    attempt.dismissedQuestion ??= m.id
    if (t.status === 'waiting') return t
    if (t.status === 'interrupted' || t.status === 'failed') {
      // A disconnect or Stop exchange can already have parked this lead.
      const status = t.status
      if (waitForChildren(p, t)) t.status = status
    }
  }
  interruptForDismissal(p, t) {
    // Keep delegated reports mandatory on explicit Resume.
    waitForChildren(p, t)
    t.status = 'interrupted'
    delete t.peer
    this.activity(p, t.worker, 'task', 'Interrupted after the question was dismissed', t.id)
  }
  async finish(p, w, turn) {
    const r = w.run
    if (!r || r.finishing || (turn.id && turn.id !== r.turn)) return
    r.finishing = true
    this.expireRequests(w)
    // A request to interrupt is only intent. A successful completion can
    // overtake that RPC. Moving finished work would run it a second time.
    const uncertain = closeStopReview(p, r, 'Turn ended')
    const stopped = !!r.stop
    const reviewCompletion = uncertain && turn.status === 'completed' && r.task
    const missedStop = () => {
      clearStop(r)
      this.activity(p, w.id, 'task', 'The turn ended before it could be interrupted', r.task)
    }
    if (r.stop && turn.status !== 'interrupted' && !reviewCompletion) missedStop()
    usageEnded(p, w)
    this.patches.delete(w)
    const t = r.task && task(p, r.task)
    const attempt = attemptOf(p, r)
    if (attempt) {
      const observed = this.observeCheckout(attempt.cwd)
      const after = observed instanceof Promise ? await observed : observed
      if (w.run !== r) return
      attempt.after = after
    }
    if (r.planningFailure) return this.fail(p, w)
    if (reviewCompletion) {
      // Keep delegated dependencies and review-only authority on an explicit
      // Resume. A late completion is not permission for a charged continuation.
      const delegated = waitForChildren(p, t)
      if (
        delegated ||
        attempt?.dismissedQuestion ||
        waiting(p, w.id).some((m) => m.task === t.id) ||
        sent(p, w.id).some((m) => m.resume === t.id)
      )
        return this.fail(
          p,
          w,
          'Codex finished the turn. Review the pending peer work before resuming.',
          'interrupted',
        )
      missedStop()
    }
    // A timed-out move must never start a second owner on a late confirmation.
    if (uncertain && r.move && turn.status === 'interrupted')
      return this.fail(
        p,
        w,
        'Codex confirmed the interruption late. Review before reassigning.',
        'interrupted',
      )
    if (!r.stop && turn.status !== 'completed')
      return this.fail(
        p,
        w,
        turn.error?.message || 'Turn stopped before completion.',
        turn.status === 'failed' ? 'failed' : 'interrupted',
      )
    if (r.planning && !r.stop) {
      try {
        check(r.finalAnswer, 'The lead did not return a final answer.')
        t.proposal = parseProposal(p, t, r.key, r.output)
        t.proposal.message = r.planningMessage
      } catch (err) {
        return this.fail(p, w, 'Could not prepare the mission. ' + err.message)
      }
    }
    // Do not begin a new imported command after a stop request or an
    // unanswered dismissal, even if the turn itself completed.
    if (w.imported && !stopped && !r.planning && !attempt?.dismissedQuestion) {
      const line = r.output?.trimEnd().split('\n').at(-1)
      const prefix = 'RELAY_' + r.key + ' '
      if (line?.startsWith(prefix))
        try {
          const { tool, arguments: args } = JSON.parse(line.slice(prefix.length))
          const result = this.agent(p, w, tool, args)
          if (result instanceof Promise) await result
          if (w.run !== r) return
        } catch (err) {
          if (w.run === r) this.fail(p, w, 'Relay action failed. ' + err.message)
          return
        }
    }
    if (r.move && !p.workers.some((x) => x.id === r.move && !x.archived && !this.archiving.has(x)))
      return this.fail(
        p,
        w,
        'The destination is unavailable. Choose an active thread to reassign.',
        'interrupted',
      )
    endAttempt(p, r, r.stop ? (r.stop === 'cancel' ? 'cancelled' : 'interrupted') : 'completed')
    w.run = null
    if (r.stop) {
      // Interrupting a recipient's own task does not settle another worker's
      // unanswered question or an unconfirmed delivery to this thread.
      for (const i of p.issues)
        if (!i.closed && i.worker === w.id && i.kind !== 'delivery' && !i.peerQuestion)
          i.closed = 'Interrupted'
      if (t) {
        this.closeTaskIssues(p, t, 'Interrupted')
        if (r.stop === 'interrupt' && attempt?.dismissedQuestion) waitForChildren(p, t)
        applyTaskStop(p, t, r.stop, r.move)
      }
      this.activity(
        p,
        w.id,
        'task',
        r.move
          ? 'Reassigned to ' + nameOf(p, r.move)
          : r.stop === 'cancel'
            ? 'Cancelled assignment'
            : 'Interrupted work',
        t?.id,
      )
    } else if (t && attempt?.dismissedQuestion) {
      // The provider turn ended successfully, but its assignment did not.
      this.interruptForDismissal(p, t)
    } else if (t?.proposal) {
      const count = t.proposal.steps.length
      this.complete(
        p,
        w,
        t,
        count + (count === 1 ? ' proposed stage' : ' proposed stages') + ' · ' + t.proposal.goal,
      )
    } else if (t) {
      if (p.issues.some((i) => i.task === t.id && !i.closed && !i.peerQuestion)) {
        // Imported threads can finish by posting a decision request. Save
        // that transition after clearing w.run so restart cannot replay it.
        t.status = 'blocked'
        this.observe(p)
      } else if (
        waiting(p, w.id).some((m) => m.task === t.id) ||
        sent(p, w.id).some((m) => m.resume === t.id)
      ) {
        t.status = 'waiting'
        t.peer = true
      } else if (!waitForChildren(p, t)) this.complete(p, w, t, r.output || 'Turn completed.')
      if (t.status === 'waiting') this.activity(p, w.id, 'task', 'Waiting for input', t.id)
    } else {
      const m = p.messages.find((m) => m.id === r.delivery)
      // Keep ambiguous prose in the specialist's conversation. Explicit
      // replies have already been routed by ID. Escalate any unanswered ones.
      if (
        !stopped &&
        m?.kind === 'question' &&
        m.to === w.id &&
        m.state === 'received' &&
        !m.dismissed &&
        this.questionTurns.allows(r, m) &&
        !open(p, w.id) &&
        r.output?.trim() &&
        !r.output.includes('RELAY_' + r.key)
      ) {
        if (m.from) this.post(p, { kind: 'message', to: m.from, text: r.output, replyTo: m.id }, w.id)
        else this.ack(p, w.id, m.id, r.output)
      }
      this.activity(p, w.id, 'reply', 'Finished reviewing message', r.delivery)
    }
    this.escalateUnanswered(p, w, r)
    this.pump(p)
  }
  escalateUnanswered(p, w, r) {
    // A busy thread can accept a question but end before it replies.
    // A failed dedicated delivery already has its own retry/dismiss issue.
    for (const m of p.messages) {
      if (m.attempt !== r.key || m.kind !== 'question' || !m.from || m.state !== 'received' || m.dismissed)
        continue
      if (p.issues.some((i) => !i.closed && i.message === m.id)) continue
      const i = {
        id: id(),
        worker: m.from,
        task: m.task,
        kind: 'question',
        peerQuestion: true,
        title: short(m.text),
        reason:
          w.name +
          ' ended the turn without answering ' +
          nameOf(p, m.from) +
          '. Respond to unblock the sender.',
        message: m.id,
        at: Date.now(),
      }
      p.issues.unshift(i)
      this.activity(p, i.worker, 'issue', i.title, i.id)
    }
  }
  complete(p, w, t, result) {
    t.result = result
    const decisionChange = decisionWaitReason(p, t)
    if (t.review || t.proposal || decisionChange) {
      t.status = 'blocked'
      const i = {
        id: id(),
        at: Date.now(),
        worker: w.id,
        task: t.id,
        kind: 'review',
        ...(t.proposal && { proposalId: t.proposal.id }),
        title: t.proposal ? 'Review proposed mission' : 'Review “' + short(t.title) + '”',
        reason: t.proposal
          ? proposalReviewReason(p, t)
          : [decisionChange, t.expected].filter(Boolean).join(' '),
        result,
      }
      p.issues.unshift(i)
      this.activity(p, w.id, 'issue', i.title, i.id)
    } else {
      t.status = 'completed'
      this.activity(p, w.id, 'task', 'Completed “' + short(t.title) + '”', t.id)
    }
  }
  resolve(p, i, a, batch) {
    check(i && !i.closed, 'This item is already resolved')
    const w = owner(p, i.worker)
    const t = i.task && task(p, i.task)
    const answer = required(a.answer, 'Answer')
    if (i.kind === 'stop') return resolveStopReview(this, p, w, i, a)
    if (i.kind === 'exchange') {
      const stopped = resolvePeerGuard(p, { ...i, deliveries: a.deliveries }, answer)
      for (const m of stopped) this.recordQuestionDismissal(p, m)
      const pair = nameOf(p, i.peer) + ' and ' + w.name
      const event = stopped.length
        ? 'Stopped automatic messages between '
        : 'Allowed six more automatic messages between '
      const count = i.deliveries.length
      const detail =
        (stopped.length ? 'Dismissed ' : 'Released ') + count + (count === 1 ? ' message.' : ' messages.')
      this.log(p, w.id, 'message', event + pair, i.message, detail)
      this.pump(p)
      return
    }
    let dismissedSender
    if (i.kind === 'review') {
      check(!t?.planOnly && !i.proposalId, 'Open the proposal to launch or decline this mission.')
      check(t?.status === 'blocked', 'Review is no longer pending')
      if (a.revise) {
        t.status = 'queued'
        t.continuation =
          'Your previous result needs changes. Address this feedback and verify your revision: ' + answer
        delete t.result
      } else {
        check(answer === 'Accept result', 'Choose whether to accept this result')
        i.acceptance = reviewReceipt(p, t, a.reviewChanges)
        t.status = 'completed'
      }
    } else if (i.kind === 'dependency') {
      if (answer === 'Skip cancelled prerequisites') {
        t.deps = t.deps.filter((k) => {
          const dep = task(p, k)
          return dep.status !== 'cancelled' || dep.parent === t.id
        })
        t.codeDeps = t.codeDeps?.filter((k) => t.deps.includes(k))
        delete t.waitReason
        t.status = 'queued'
      } else {
        check(answer === 'Cancel task', 'Choose whether to skip the prerequisite')
        this.closeTaskIssues(p, t, answer)
        t.status = 'cancelled'
      }
    } else if (i.kind === 'permission') {
      check(['Allow once', 'Decline'].includes(answer), 'Choose whether to grant permission')
      const accept = answer === 'Allow once'
      const value = i.permissions
        ? { permissions: accept ? i.permissions : {}, scope: 'turn' }
        : { decision: accept ? 'accept' : 'decline' }
      this.answerRequest(w, i, value)
    } else if (i.kind === 'input') {
      const answers = Object.fromEntries(
        i.questions.map((q) => [q.id, { answers: [required(a.answers[q.id])] }]),
      )
      this.answerRequest(w, i, { answers })
    } else if (i.kind === 'overlap') {
      if (answer === 'Wait') t.deps = revisedDeps(p, t, [...t.deps, i.other])
      else {
        check(answer === 'Proceed', 'Choose whether to wait')
        t.allowOverlap = true
      }
      t.status = 'queued'
    } else if (i.kind === 'question') {
      if (i.peerQuestion) {
        const m = check(
          p.messages.find((m) => m.id === i.message),
          'Question unavailable',
        )
        this.post(p, { kind: 'message', to: m.from, text: answer, replyTo: m.id }, m.to, true)
      } else if (i.request != null) {
        const output = toolResult(answer)
        this.answerRequest(w, i, output)
        if (i.op) p.calls[i.op].response = output
      }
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
      if (i.op) Object.assign(p.calls[i.op], { note: note.id, revision: note.revision ?? 1 })
      batch?.note.sources.push({ worker: w.id, issue: i.id, source })
      if (t && !p.demo && !i.peerQuestion && i.request == null) {
        // No live request received this answer. Bind its version to the next
        // turn so a subsequent correction can hold the task before dispatch.
        t.decisionRefs ??= []
        if (!t.decisionRefs.some((ref) => ref.id === note.id))
          t.decisionRefs.push({ id: note.id, revision: 1 })
        t.continuation = decisionContinuation
        // A final-line decision blocked this assignment before finish() could
        // mark its peer wait. A partial answer must not start a paid turn.
        if (waiting(p, t.worker).some((m) => m.task === t.id)) t.peer = true
        // Answering a final-line decision doesn't resolve a separate peer dismissal.
        if (t.attempts?.at(-1)?.dismissedQuestion) dismissedSender = t
        else t.status = 'queued'
      }
      if (p.demo) addReply(w, id(), 'I’ll use that decision to continue the assignment.')
    } else {
      check(['Resume', 'Dismiss'].includes(answer), 'Choose whether to resume')
      const m = p.messages.find((m) => m.id === i.message)
      if (answer === 'Dismiss') dismissStoppedQuestions(p, i)
      if (answer === 'Resume') {
        if (t) {
          checkResume(t, a)
          resumeTask(p, t)
          t.continuation = 'Continue from the previous attempt. Verify changes before redoing any work.'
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
        dismissedSender = this.recordQuestionDismissal(p, m)
      }
    }
    i.closed = answer
    if (dismissedSender) this.interruptForDismissal(p, dismissedSender)
    if (i.kind === 'review' && t.status === 'completed') {
      const replies = p.messages.filter((m) => m.resume === t.id)
      this.repairReplies(p, replies)
    }
    if (t?.status === 'blocked' && !open(p, w.id)) t.status = 'working'
    this.log(p, w.id, 'decision', 'Resolved “' + short(i.title) + '”', i.id, answer)
    // The primary response is already accepted and persisted. Fan out to
    // exact live duplicates only. A lost duplicate must not reopen consent.
    if (i.op) {
      for (const [request, live] of this.requests) {
        if (live.issue !== i) continue
        this.requests.delete(request)
        if (w.run !== live.run || w.run.stop || w.run.finishing || !this.client.online) continue
        try {
          this.client.answer(request, p.calls[i.op].response)
        } catch {
          this.log(p, w.id, 'issue', 'Could not confirm a repeated decision reply', i.id)
        }
      }
    }
    if (!batch) this.pump(p)
  }
  addWorker(p, a, extra) {
    const w = newWorker(p, a, this.modelCatalog(), extra)
    if (w.lead) p.workers.forEach(revokeLead)
    p.workers.push(w)
    this.log(
      p,
      w.id,
      'worker',
      a.fork
        ? 'Forked from ' + owner(p, a.fork).name
        : a.importId
          ? 'Imported Codex thread'
          : 'Joined the project',
      w.id,
    )
    return w
  }
  async isolatedWorker(p, a, register) {
    const fields = workerFields(p, a, this.modelCatalog())
    const pending = this.preparing.get(p) || new Set()
    this.preparing.set(p, pending)
    const name = fields.name.toLowerCase()
    check(!pending.has(name), 'This worktree is already being prepared')
    pending.add(name)
    try {
      const worktree = await this.prepareWorktree(p.cwd, fields.name, this.worktreeRoot)
      // Recheck before registering or logging a worker. Keep registration and
      // delegation synchronous so another turn cannot intervene.
      try {
        if (register) return register(worktree)
      } catch (error) {
        if (p.workers.some((w) => w.cwd === worktree.cwd)) throw error
        // Git already created the checkout. Keep its location in project
        // activity only, with no task or thread link and no tool disclosure.
        this.log(
          p,
          null,
          'warning',
          'Isolated worktree left unassigned on branch ' + worktree.branch,
          undefined,
          worktree.cwd,
        )
        throw error
      }
      const worker = this.addWorker(p, a, worktree)
      this.log(
        p,
        worker.id,
        'worker',
        'Created isolated checkout ' + worktree.branch,
        worker.id,
        worktree.cwd,
      )
      return worker
    } finally {
      pending.delete(name)
      if (!pending.size) this.preparing.delete(p)
    }
  }
  async worker(p, a) {
    const fields = workerFields(p, a, this.modelCatalog())
    check(!this.preparing.get(p)?.has(fields.name.toLowerCase()), 'This worktree is already being prepared')
    check(!a.fork || !a.importId, 'Choose either fork or import')
    if (!a.fork && !a.importId && !p.demo && (a.isolated ?? p.isolated))
      return (await this.isolatedWorker(p, a)).id
    let extra = {}
    if (a.fork) {
      const src = owner(p, a.fork)
      check(!src.archived, 'Restore the source thread first')
      extra = { chat: structuredClone(src.chat), imported: src.imported, cwd: src.cwd, branch: src.branch }
      if (src.cwd) await verifyCheckout(src.cwd)
      if (src.codex) {
        const connection = this.connection
        const response = await this.client.rpc('thread/fork', {
          threadId: src.codex,
          ...options(checkout(p, src)),
          model: this.config(p, fields).model,
          excludeTurns: true,
          deferGoalContinuation: true,
        })
        check(connection === this.connection, 'The Codex connection changed while forking this thread.')
        const { thread } = response
        this.planning.capture(thread.id, response)
        extra.codex = thread.id
        if (src.managedDelegation) extra.managedDelegation = true
        this.loaded.add(thread.id)
        await this.client.rpc('thread/name/set', { threadId: thread.id, name: a.name })
      }
    }
    if (a.importId) {
      check(!p.demo, 'Open a local repository to import threads')
      const { thread } = await this.client.rpc('thread/read', { threadId: a.importId, includeTurns: false })
      check(
        thread.id === a.importId && realpathSync(thread.cwd) === p.cwd,
        'Thread is outside the current project',
      )
      check(thread.status?.type !== 'active', 'This thread is already busy')
      extra = { codex: thread.id, imported: true, chat: await this.conversation(thread.id) }
      check(!this.find(thread.id).w, 'This Codex thread has already been added')
    }
    return this.addWorker(p, a, extra).id
  }
  async listThreads(p) {
    if (p.demo) return []
    let cursor
    const choices = []
    do {
      const page = await this.client.rpc('thread/list', {
        cwd: p.cwd,
        limit: 100,
        cursor,
        sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
        sortKey: 'updated_at',
        useStateDbOnly: true,
      })
      for (const row of page.data) {
        if (row.cwd === p.cwd && !this.find(row.id).w)
          choices.push({ id: row.id, name: row.name || '', preview: row.preview || '' })
      }
      cursor = page.nextCursor
    } while (cursor)
    return choices
  }
  closeTaskIssues(p, t, why) {
    const retired = new Set()
    for (const m of p.messages) {
      const question = m.task === t.id && m.kind === 'question' && m.state !== 'acted'
      // A held reply belongs to the old assignment. Retain the answer in
      // the transcript without waking its former worker after cancellation.
      if (question || (m.resume === t.id && m.state === 'sent')) {
        m.dismissed = true
        m.failed = false
        retired.add(m.id)
      }
    }
    for (const i of p.issues)
      if (!i.closed && (i.task === t.id || (i.kind === 'delivery' && retired.has(i.message)))) i.closed = why
    delete t.peer
  }
  async stop(p, w, stop, move) {
    const r = beginStop(w, stop, move)
    this.save(p)
    try {
      await this.client.rpc('turn/interrupt', { threadId: w.codex, turnId: r.turn })
    } catch (err) {
      if (err?.code === 'CODEX_RPC_TIMEOUT' && w.run === r && !r.finishing) {
        openStopReview(this, p, w, r)
        throw new Error('Codex did not confirm the stop. Open the inbox to review the active turn.')
      }
      if (rollbackStop(w, r)) {
        this.save(p)
        this.pump(p)
        throw err
      }
    }
    check(
      r.stop,
      'The turn ended before interruption was confirmed. Review the result before assigning more work.',
    )
  }
  async updateTask(p, a) {
    const t = task(p, a.id)
    const w = owner(p, t.worker)
    const next = a.worker && this.pick(p, a.worker)
    if (next && t.evidence?.kind === 'reply') check(next.id === a.worker, 'Choose an active recipient by ID.')
    checkAssignmentVersion(t, a)
    checkResultUpdate(t, next, a)
    if (a.type === 'reassign') {
      check(
        a.delegation === undefined,
        'Reassignment preserves delegation settings. Edit the assignment separately.',
      )
      verifyFinding(p, t.evidence, next, a.worker)
    }
    check(!terminal(t), 'This assignment has already ended.')
    check(!t.proposal, 'Open the proposal to launch or decline this mission.')
    check(
      a.planOnly === undefined || a.planOnly === !!t.planOnly,
      'Planning mode cannot change on an existing assignment.',
    )
    if (t.planOnly && next && ['editTask', 'reassign'].includes(a.type))
      check(next.lead, 'Choose the project lead to draft a mission.')
    check(!checkPending(t), 'Stop the running check before changing this assignment.')
    if (a.type === 'cancel' && a.queuedOnly)
      check(
        t.status === 'queued' && t.worker === a.worker,
        'This task left the queue. Refresh before cancelling.',
      )
    check(!(w.run?.checking && w.run.task === t.id), 'Wait for the checkout check to finish.')
    if (next && t.parent)
      check(next.id !== task(p, t.parent).worker, 'Choose a different worker than the delegating lead')
    if (a.type === 'editTask') {
      const fields = editFields(p, t, next, a)
      writeAssignment(this, p, a, t, fields)
    } else if (a.type === 'resume') {
      checkResume(t, a)
      check(!w.archived, 'Restore this thread first')
      for (const i of p.issues)
        if (i.task === t.id && !i.closed && ['interrupted', 'failed'].includes(i.kind)) i.closed = 'Resumed'
      resumeTask(p, t)
      t.continuation =
        'Continue work after the interruption. Inspect the previous attempt before repeating any change.'
      this.log(p, t.worker, 'task', 'Resumed “' + short(t.title) + '”', t.id)
    } else if (a.type === 'complete') {
      check(p.demo && t.status === 'working', 'Only an active example assignment can be marked complete')
      if (waitForChildren(p, t)) {
        addReply(w, id(), 'I’ll review the delegated results when the workers finish.')
        this.log(p, t.worker, 'task', 'Waiting for delegated results', t.id)
      } else {
        const result = a.result || t.expected || t.title
        addReply(w, id(), 'Example result — ' + result)
        this.complete(p, w, t, result)
      }
    } else {
      const move = a.type === 'reassign'
      checkStopTarget(w, t, a)
      if (move) check(next && next !== w, 'Choose another worker')
      if (w.run?.task === t.id)
        return this.stop(p, w, move ? 'interrupt' : a.type, move ? next.id : undefined)
      this.closeTaskIssues(p, t, move ? 'Reassigned' : 'Stopped')
      applyTaskStop(p, t, a.type, move ? next.id : undefined)
      this.log(
        p,
        w.id,
        'task',
        move
          ? 'Reassigned to ' + next.name
          : a.type === 'cancel'
            ? 'Cancelled assignment'
            : 'Interrupted work',
        t.id,
      )
    }
    this.pump(p)
    return t.id
  }
  async dispatch(p, a) {
    switch (a.type) {
      case 'declineProposal':
        return declineProposal(p, a, this)
      case 'launchMission':
        return launchMission(p, a, this)
      case 'limits':
        check(
          a.expectedDefaults === undefined || matchesDefaults(p, a.expectedDefaults),
          'Project defaults changed. Reload the current defaults before saving.',
        )
        check(Number.isSafeInteger(a.workerLimit) && a.workerLimit >= 0, 'Enter a nonnegative worker limit')
        Object.assign(p, projectPreferences(p, a, this.modelCatalog()))
        if (a.isolated !== undefined) p.isolated = !p.demo && !!a.isolated
        if (a.defaultReview !== undefined) p.defaultReview = !!a.defaultReview
        p.workerLimit = a.workerLimit
        this.log(
          p,
          null,
          'settings',
          a.workerLimit
            ? 'Set lead worker limit to ' + a.workerLimit
            : 'Disabled worker creation by the lead',
        )
        return
      case 'worker':
        return this.worker(p, a)
      case 'workerGoal': {
        const matches = p.workers.filter((w) => w.id === a.worker)
        check(matches.length === 1, 'Choose one active agent by ID.')
        const [worker] = matches
        check(!worker.archived && !this.archiving.has(worker), 'Restore the agent before setting its goal.')
        if (setWorkerGoal(worker, a)) {
          const { text, revision } = worker.goal
          this.log(
            p,
            worker.id,
            'worker',
            (text ? 'Updated' : 'Cleared') + ' worker goal · v' + revision,
            worker.id,
          )
        }
        return worker.id
      }
      case 'editWorker': {
        const w = owner(p, a.id)
        const fields = workerFields(p, a, this.modelCatalog(), w)
        if (w.codex && w.name !== fields.name) {
          const previous = receivesDelegation(w)
          await this.client.rpc('thread/name/set', { threadId: w.codex, name: fields.name })
          if (fields.receiveDelegation !== undefined) checkDelegationChoice(w, previous)
        }
        checkLead(p, a)
        if (fields.lead) {
          for (const other of p.workers) if (other !== w) revokeLead(other)
        } else revokeLead(w)
        Object.assign(w, fields)
        this.log(p, w.id, 'worker', 'Updated worker profile', w.id)
        return w.id
      }
      case 'archive':
      case 'restore': {
        const w = owner(p, a.id)
        const archive = a.type === 'archive'
        if (!!w.archived === archive) return
        if (archive) {
          check(
            !p.workers.some((source) => source.run?.move === w.id),
            'Wait for the pending reassignment before archiving this worker.',
          )
          check(
            !w.run && !open(p, w.id) && !p.tasks.some((t) => t.worker === w.id && !terminal(t)),
            'Cancel or reassign open work before archiving this worker.',
          )
          check(
            !sent(p, w.id).length &&
              !p.messages.some(
                (m) =>
                  m.kind === 'question' &&
                  m.state !== 'acted' &&
                  !m.dismissed &&
                  (m.from === w.id || m.to === w.id),
              ),
            'Resolve outstanding messages first.',
          )
        } else workerFields(p, w, this.modelCatalog(), w)
        if (w.codex) {
          check(!this.archiving.has(w), 'Thread is already being updated')
          this.archiving.add(w)
          try {
            await this.client.rpc(archive ? 'thread/archive' : 'thread/unarchive', { threadId: w.codex })
          } finally {
            this.archiving.delete(w)
          }
          this.loaded.delete(w.codex)
        }
        w.archived = archive
        if (!archive && p.workers.some((x) => x !== w && x.lead && !x.archived)) revokeLead(w)
        this.log(p, w.id, 'worker', archive ? 'Archived thread' : 'Restored thread', w.id)
        return w.id
      }
      case 'sync': {
        const w = owner(p, a.id)
        if (w.codex && !w.run) await this.sync(p, w)
        return
      }
      case 'move': {
        if (a.reset) p.workers.forEach((w) => delete w.pos)
        else {
          check(
            [a.x, a.y].every((n) => Number.isFinite(n) && n >= 0 && n <= 100),
            'Invalid position',
          )
          owner(p, a.id).pos = { x: a.x, y: a.y }
        }
        this.save(p)
        return
      }
      case 'runCheck':
        return this.checks.start(p, a)
      case 'stopCheck':
        return this.checks.stop(p, a)
      case 'task':
        return this.createTask(p, a)
      case 'confirmDecision': {
        const t = task(p, a.task)
        const w = owner(p, t.worker)
        const pendingPlan =
          t.planOnly &&
          t.proposal &&
          t.status === 'blocked' &&
          p.issues.some(
            (i) => i.task === t.id && !i.closed && i.kind === 'review' && i.proposalId === t.proposal.id,
          )
        check(
          (pendingPlan || ['waiting', 'queued', 'interrupted', 'failed'].includes(t.status)) &&
            w.run?.task !== t.id,
          'This assignment changed. Review its current state before updating decisions.',
        )
        t.decisionRefs = confirmDecision(p, t, a)
        this.log(
          p,
          t.worker,
          'task',
          'Accepted decision v' + a.revision + ' for “' + short(t.title) + '”',
          t.id,
        )
        this.pump(p)
        return t.id
      }
      case 'recheck': {
        const t = task(p, a.task)
        check(t.codeDeps?.length && t.status === 'waiting', 'Choose an assignment waiting for code.')
        delete t.waitReason
        this.save(p)
        this.pump(p)
        return t.id
      }
      case 'prioritize':
      case 'moveQueued': {
        const moved = moveQueued(p, a)
        if (!moved) return
        const { selected: t, position } = moved
        const where = position === 1 ? 'the front of the queue' : 'queue position ' + position
        this.log(p, t.worker, 'task', 'Moved “' + short(t.title) + '” to ' + where, t.id)
        this.pump(p)
        return
      }
      case 'chat': {
        const w = this.pick(p, a.worker)
        const text = required(a.text, 'Message')
        if (a.expectedTurnId !== undefined)
          check(
            a.expectedTurnId && w.run?.turn === a.expectedTurnId && !w.run.finishing,
            'The active turn changed. Review the latest reply before sending.',
          )
        if (p.demo && active(p, w.id)) {
          addChat(w, 'user', text)
          this.log(p, w.id, 'steer', 'Updated direction', null, short(text))
          return
        }
        if (w.run) return this.steer(p, w, text)
        check(!open(p, w.id), 'Resolve this thread’s inbox item first')
        return this.createTask(p, { type: 'task', worker: w.id, title: text, key: a.key })
      }
      case 'interrupt': {
        const w = this.pick(p, a.worker)
        const t = w.run ? w.run.task && task(p, w.run.task) : active(p, w.id)
        if (t) checkAssignmentVersion(t, a)
        checkStopTarget(w, t, a)
        if (w.run) return this.stop(p, w, 'interrupt')
        return this.updateTask(p, { type: 'interrupt', id: t?.id })
      }
      case 'editTask':
      case 'resume':
      case 'cancel':
      case 'reassign':
      case 'complete': {
        const recovery = p.issues.find((i) => !i.closed && i.stop && i.task && i.task === a.id)
        if (recovery) return releaseStop(this, p, recovery, a, () => this.updateTask(p, a))
        return this.updateTask(p, a)
      }
      case 'message':
        return this.post(p, a, a.from ? this.pick(p, a.from).id : undefined, true)
      case 'dismissDeferred': {
        const m = dismissDeferred(p, a.id)
        this.log(p, m.to, 'message', 'Dismissed a deferred ' + m.kind, m.id)
        return m.id
      }
      case 'ack': {
        const m = check(
          p.messages.find((m) => m.id === a.id),
          'Unknown message',
        )
        if (m.kind === 'question' && m.from)
          return this.post(
            p,
            { kind: 'message', to: m.from, text: a.result, replyTo: a.id, key: a.key },
            m.to,
            true,
          )
        this.ack(p, m.to, m.id, a.result, true)
        this.pump(p)
        return m.id
      }
      case 'resolveGroup': {
        const result = resolveGroup(p, a, (issue, reply, batch) => this.resolve(p, issue, reply, batch))
        if (result.resolved.length) this.pump(p)
        return result
      }
      case 'resolve': {
        const issue = p.issues.find((i) => i.id === a.id) || peerGuardIssues(p).find((i) => i.id === a.id)
        if (issue?.stop && !issue.closed)
          return releaseStop(this, p, issue, a, () => this.resolve(p, issue, a))
        return this.resolve(p, issue, a)
      }
      case 'brief':
        if (updateBrief(p, a)) this.log(p, null, 'note', 'Updated project brief to v' + p.briefRevision)
        return
      case 'deleteNote':
      case 'note': {
        const { note, event, detail } = updateNote(p, a)
        if (event) this.log(p, null, 'note', event, note.id, detail)
        if (note.decision && a.id) this.pump(p)
        return note.id
      }
      default:
        throw new Error('Unknown action')
    }
  }
  async action(a) {
    const key = required(a.key, 'Request key')
    if (a.type === 'sendResult') return sendResult(this, a)
    if (a.type === 'open') {
      const spec = repository(a.cwd)
      const existing = this.projects.find((x) => x.cwd === spec.cwd)
      if (existing) {
        existing.branch = spec.branch
        this.save(existing)
        return existing.id
      }
      const p = makeProject(spec.name, spec.cwd, spec.branch)
      this.projects.push(p)
      this.log(p, null, 'project', 'Opened ' + p.name)
      return p.id
    }
    if (a.type === 'reconnect') {
      if (this.client.online) await this.client.refreshAccount()
      else await this.client.connect()
      this.projects.forEach((p) => this.pump(p))
      this.changed()
      return
    }
    const p = check(
      this.projects.find((x) => x.id === a.project),
      'Project not found',
    )
    const reader = this.readers.get(a.type)
    if (reader) return reader(p, a)
    if (a.type === 'retryStorage') {
      const hold = this.runtimeWrites.hold(p)
      if (!hold) return
      check(a.id === hold.id, 'The storage warning changed. Refresh and try again.')
      check(
        this.runtimeWrites.retry(p),
        'Could not save the workspace. Check available disk space and access to the Relay database, then retry.',
      )
      this.changed()
      this.pump(p)
      return
    }
    if (a.type === 'pause' || a.type === 'pauseWorker') return pauseQueue(this, p, a, key)
    if (a.type !== 'sync' && p.calls['action:' + key]?.pauseRequest)
      throw new Error('This request key already belongs to a queue action.')
    const sync = a.type === 'sync'
    const op = 'action:' + key
    if (
      a.type === 'sendUpdate' ||
      a.type === 'withdrawMessage' ||
      isScheduleAction(a.type) ||
      isBudgetAction(a.type)
    ) {
      check(!this.inflight.has(JSON.stringify([p.id, key])), 'Another action is using this request key.')
      if (a.type === 'sendUpdate') return sendUpdate(this, p, a, op)
      if (a.type === 'withdrawMessage') return withdrawMessage(this, p, a, op)
      if (isBudgetAction(a.type)) return commitBudget(p, a, this, op)
      return scheduleAction(p, a, this, op)
    }
    if (!sync && p.calls[op]) {
      check(!p.calls[op].updateRequest, 'This request key already belongs to a team update.')
      check(!p.calls[op].scheduleRequest, 'This request key already belongs to a scheduled review.')
      check(!p.calls[op].usageRequest, 'This request key already belongs to a budget action.')
      return p.calls[op].result
    }
    // Single sends and question replies use their request key as a message
    // ID. An update copy has a separate ID and cannot confirm either send.
    if (a.type === 'message' || a.type === 'ack')
      check(!p.messages.some((m) => m.id === key && m.updateId), 'Use a new request key for this message.')
    // Sync writes chat history but must never consume a mutation key. Only
    // coalesce concurrent refreshes for the same project, worker and request.
    const flight = JSON.stringify(sync ? [p.id, 'sync', a.id, key] : [p.id, key])
    if (this.inflight.has(flight)) return this.inflight.get(flight)
    const exec = async () => {
      if (sync) return this.dispatch(p, a)
      if (a.type === 'reset') {
        check(p.demo, 'Only the demo can be reset.')
        this.reset()
        const next = this.projects.find((x) => x.demo)
        next.calls[op] = { result: next.id }
        this.save(next)
        return next.id
      }
      const result = await this.dispatch(p, a)
      // An assignment write (including chat on an idle worker) already
      // committed its receipt before notifying listeners or pumping work.
      if (a.type === 'task' || a.type === 'editTask' || (a.type === 'chat' && p.calls[op])) return result
      p.calls[op] = { result }
      this.save(p)
      return result
    }
    const run = exec()
    this.inflight.set(flight, run)
    try {
      return await run
    } finally {
      this.inflight.delete(flight)
    }
  }
}
