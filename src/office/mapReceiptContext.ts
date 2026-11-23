import { messagePairs } from '../../server/message-pairs.mjs'
import { attemptReceipts } from '../deferredAttachments'
import { deliveryConnections } from '../messageWait'
import type { MissionProject } from '../missions/plan'
import type { MissionScope } from '../missions/scope'
import { unique, uniqueById } from '../records'
import type { Account, Message } from '../types'

export const mapMessageWait = (p: MissionProject, accounts: Account[]) =>
  deliveryConnections(p, { accounts, online: accounts.some((a) => a.online) })

export function dismissReason(m?: Message) {
  return m?.dismissed && typeof m.dismissReason === 'string' && m.dismissReason.trim()
    ? m.dismissReason
    : undefined
}

// Only expand context for a specific receipt. Both the Messages filter
// and the inspector must check the exact queue head and assignment.
export function receiptContext(p: MissionProject, accounts?: Account[], scope?: MissionScope) {
  let waits: ReturnType<typeof mapMessageWait> | undefined
  const exchange = messagePairs(p)
  const peers = new Set(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => w.id),
  )
  const replyTargets = new Set(p.messages.map((m) => m.replyTo))
  let runs: ReturnType<typeof attemptReceipts> | undefined
  const current =
    !!p.id?.trim() &&
    !p.activityStale &&
    !p.storageHold &&
    (!scope || unique(p.missions ?? [], scope.mission.id) === scope.mission)
  return (m: Message) => {
    const links = exchange(m)
    if (!links) return
    const reply = m === links.question ? links.reply : undefined
    const replyReason = reply && (!scope || scope.messages.has(reply.id)) ? dismissReason(reply) : undefined
    // A reply's own task may be unrelated work on the answering agent.
    // Neither the shared budget root nor the recipient's run identifies it.
    const returning = m.replyTo !== undefined || m.resume !== undefined
    const source = returning ? (links.reply === m ? links.question : undefined) : m
    const task = returning ? links.request : links.origin
    if (
      !current ||
      !source ||
      !['message', 'question', 'handoff'].includes(m.kind) ||
      !m.from ||
      !peers.has(m.from) ||
      !peers.has(m.to) ||
      (replyTargets.has(source.id) && links.question !== source) ||
      (scope && (!scope.messages.has(m.id) || !scope.messages.has(source.id)))
    )
      return { replyReason }

    function accountWait() {
      if (!accounts?.length || p.demo || p.paused || m.state !== 'sent') return
      waits ??= mapMessageWait(p, accounts)
      return waits(m)
    }
    if (!source.task && !m.resume && source.at <= m.at) return { replyReason, wait: accountWait() }
    if (
      !task ||
      source.from !== task.worker ||
      source.task !== task.id ||
      !(task.at <= source.at && source.at <= m.at) ||
      (scope && !scope.tasks.has(task.id)) ||
      typeof task.title !== 'string' ||
      !task.title.trim()
    )
      return { replyReason }
    if ('senderAttempt' in source && source.senderAttempt !== undefined) {
      runs ??= attemptReceipts(p)
      const run = typeof source.senderAttempt === 'string' && runs.confirmed(source.senderAttempt)
      if (!run || run.task !== task || run.attempt.worker !== source.from) return { replyReason }
    }
    return { replyReason, related: task.title, wait: accountWait() }
  }
}
