import { isPermission } from '../attention/signals.mjs'
import { cancellationMatch, cancellationRecord } from '../cancellationReceipt'
import type { Issue, Project } from '../types'

type Outcome = {
  state: 'Allowed' | 'Declined' | 'Dismissed' | 'Expired' | 'Unconfirmed' | 'Closed'
  text: string
}

const recovery = (i: Issue) => ['failed', 'interrupted', 'delivery'].includes(i.kind)
const turnGrant = (i: Issue) => 'permissions' in i && i.permissions != null

export function dismissalNotice(p: Project, i: Issue) {
  if (i.closed || i.stop || !recovery(i)) return
  if (i.task) return 'Dismiss closes this request without resuming the task.'
  const question =
    !i.deliveries &&
    p.messages.find(
      (m) =>
        m.id === i.message &&
        m.to === i.worker &&
        m.kind === 'question' &&
        !m.dismissed &&
        m.state !== 'acted',
    )
  if (
    question &&
    p.tasks.some(
      (t) =>
        t.id === question.task &&
        t.worker === question.from &&
        (t.status === 'waiting' || t.status === 'working'),
    )
  ) {
    const sender = p.workers.find((w) => w.id === question.from)
    return (
      'Dismissing this question leaves it unanswered and may interrupt ' +
      (sender?.name || 'the sender') +
      '’s task.'
    )
  }
  return 'Dismiss closes this request without retrying delivery.'
}

// A question or a request for changes may have a free-form answer that
// happens to be "Dismiss". Only interpret a specific request's fixed choices.
export function recordedOutcome(i: Issue): Outcome | undefined {
  if (!i.closed) return
  if (i.closed === 'Dismiss' && recovery(i))
    return {
      state: 'Dismissed',
      text: i.task ? 'Dismissed without resuming the task.' : 'Dismissed without retrying delivery.',
    }
  if (i.closed === 'Reply retired' && recovery(i)) return { state: 'Closed', text: i.closed }
  if (!isPermission(i)) return
  const text = i.closed
  if (text === 'Allow once')
    return {
      state: 'Allowed',
      text: turnGrant(i) ? 'Allowed for this turn' : 'Allowed once',
    }
  if (text === 'Decline') return { state: 'Declined', text: 'Declined' }
  if (text === 'Expired') return { state: 'Expired', text: 'Permission request expired' }
  if (text === 'Patch changed. Could not confirm decline.') return { state: 'Unconfirmed', text }
  return { state: 'Closed', text }
}

type RecordSummary = {
  state: Outcome['state'] | 'Open' | 'Resolved' | 'Skipped' | 'Cancelled'
  context?: string
  match?: string
  source: string
}

// Keep the Inbox and workspace search tied to the same visible evidence.
// In particular, a saved receipt replaces a possibly stale original summary.
export function decisionRecord(p: Project, i: Issue, query: string): RecordSummary {
  if (i.kind === 'dependency' && i.closed) {
    const record = cancellationRecord(i)
    const { receipt, ids, skipped } = record
    const context = receipt
      ? (skipped ? 'Skipped prerequisites' : 'Task cancelled') + ' · ' + receipt.title
      : 'Closed · ' + i.closed
    const entries = query
      ? receipt?.entries.map((e) => e.title + ' ' + (e.code ? 'Require code' : 'Result only'))
      : undefined
    return {
      state: receipt ? (skipped ? 'Skipped' : 'Cancelled') : 'Closed',
      context,
      match: cancellationMatch(i, query, record),
      source: query ? [i.kind, i.closed, context, ...ids, ...(entries ?? [i.reason])].join(' ') : '',
    }
  }
  const outcome = recordedOutcome(i)
  const state = outcome?.state ?? (!i.closed ? 'Open' : i.closed === 'Expired' ? 'Expired' : 'Resolved')
  const task =
    !i.closed &&
    isPermission(i) &&
    i.task &&
    p.tasks.find(
      (t) => t.id === i.task && t.worker === i.worker && (t.status === 'blocked' || t.status === 'working'),
    )
  const context =
    outcome?.text ??
    (task ? 'Task · ' + task.title.split(/[\r\n\u2028\u2029]/, 1)[0].slice(0, 100) : undefined)
  const choice = outcome?.state === 'Allowed' && turnGrant(i) ? 'Allow for turn' : i.closed
  return {
    state,
    context,
    source: query ? [i.reason, choice, i.kind, context, outcome?.state].join(' ') : '',
  }
}
