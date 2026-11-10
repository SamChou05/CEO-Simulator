import { completionText, matchesCompletionTitle, validTitleFilter } from './completion-text.mjs'
import { checkDeferred, DeferredQueueLimit } from './deferred-messages.mjs'
import { writeQueue } from './queue-write.mjs'
import { id } from './store.mjs'
import { tagUsageMessage } from './usage/budget.mjs'
import { check } from './validation.mjs'
import { uniqueWorker } from './worker-location.mjs'
import {
  completionCandidates,
  completionEndpoints,
  ruleAccount,
  ruleAccountsMatch,
} from './completion-address.mjs'
import { accountId, accountPattern, threadAccountMismatch } from './accounts/routing.mjs'
import { requireAssignmentVersion } from './assignment-version.mjs'
import { identifier } from './attempt-evidence.mjs'

function endpoint(c, p, key, index) {
  const worker = index ? index.get(key) : uniqueWorker(p, key)
  if (worker && !worker.archived && worker.provider !== 'claude' && !c.archiving.has(worker)) return worker
}

function validAccount(c, worker) {
  return ruleAccount(worker) && !threadAccountMismatch(c.client, worker)
}

function reviewedAddress(endpoints, from, to) {
  check(
    JSON.stringify(endpoints) === JSON.stringify(completionEndpoints(from, to)),
    'The agents changed. Review the sender and recipient again.',
  )
}

function validSettings(choice) {
  return (
    typeof choice.note === 'string' &&
    choice.note.length <= 500 &&
    choice.note.isWellFormed() &&
    typeof choice.includeResult === 'boolean' &&
    typeof choice.defer === 'boolean'
  )
}

function directTask(p, task) {
  return (
    !task.parent &&
    !task.mission &&
    !task.proposal &&
    !task.planOnly &&
    !task.handoff &&
    task.evidence?.kind !== 'check' &&
    task.evidence?.kind !== 'result' &&
    !p.missions?.some((mission) => mission.steps?.some((step) => step.task === task.id))
  )
}

const settings = ['mode', 'from', 'to', 'note', 'includeResult', 'defer']
const requestFields = new Set([...settings, 'endpoints'])
const savedFields = new Set([...settings, 'id', 'fromAccount', 'toAccount'])

function validSavedUpdate(p, task, choice) {
  return (
    directTask(p, task) &&
    choice.from === task.worker &&
    choice.to !== choice.from &&
    Object.keys(choice).every((key) => savedFields.has(key))
  )
}

// Bind a choice before the assignment write. Neither a client-supplied
// origin nor a display-name fallback can identify this task's recipient.
export function reviewCompletionUpdate(c, p, task, worker, a) {
  const choice = a.completionUpdate
  const editing = a.type === 'editTask'
  check(!c.runtimeWrites.hold(p), 'Retry saving project activity before choosing completion updates.')
  check(
    (editing || a.type === 'task') &&
      directTask(p, task) &&
      !a.mission &&
      !a.proposal &&
      !a.parent &&
      worker.id === a.worker &&
      endpoint(c, p, a.worker) === worker &&
      (worker.provider ?? 'codex') === 'codex',
    'Choose an available Codex agent by ID on a standalone assignment.',
  )
  if (editing) {
    requireAssignmentVersion(task, a)
    check(p.tasks.filter((row) => row.id === task.id).length === 1, 'Review the current assignment.')
    if (choice === null) return undefined
  }
  if (choice?.mode === 'off' && Object.keys(choice).length === 1) return { mode: 'off' }
  check(
    choice?.mode === 'once' &&
      choice.from === worker.id &&
      Object.keys(choice).every((key) => requestFields.has(key)) &&
      validSettings(choice),
    'Review the one-time update, delivery settings and note of up to 500 characters.',
  )
  const to = endpoint(c, p, choice.to)
  check(to && to !== worker, 'Choose a different available agent in this project.')
  reviewedAddress(choice.endpoints, worker, to)
  check(validAccount(c, worker) && validAccount(c, to), 'Check both agents’ Codex accounts before sharing.')
  return {
    mode: 'once',
    id: id(),
    from: worker.id,
    to: to.id,
    fromAccount: ruleAccount(worker),
    toAccount: ruleAccount(to),
    note: choice.note.trim(),
    defer: choice.defer,
    includeResult: choice.includeResult,
  }
}

const changedConnection = 'This connection changed. Reopen it to review the latest rule.'

function reviewPair(a, from, to, current) {
  check(from && to && from !== to, 'Choose two available agents in this project.')
  check((current ? current.id : null) === a.expectedRule, changedConnection)
  reviewedAddress(a.endpoints, from, to)
}

function reviewedRule(a, from, to, approved, current) {
  check(approved(from) && approved(to), 'Check both agents’ Codex accounts before saving this rule.')
  check(
    a.remove === undefined &&
      validSettings(a) &&
      (a.paused === undefined || typeof a.paused === 'boolean') &&
      (!current?.paused || a.paused !== undefined),
    'Review the delivery settings and enter at most 500 characters.',
  )
  // A client unaware of a filter may remove the rule, but may not
  // inadvertently widen it. Removing just the filter requires explicit null.
  check(
    a.titleContains === null ||
      (a.titleContains === undefined
        ? current?.titleContains === undefined
        : validTitleFilter(a.titleContains)),
    'Check the task title filter and enter a phrase of up to 100 characters.',
  )
  return {
    id: id(),
    ...(a.titleContains && { titleContains: a.titleContains.trim() }),
    ...(current && ruleAccountsMatch(current, from, to) && { origin: current.origin ?? current.id }),
    ...(a.paused && { paused: true }),
    from: from.id,
    to: to.id,
    fromAccount: ruleAccount(from),
    toAccount: ruleAccount(to),
    defer: a.defer,
    note: a.note.trim(),
    includeResult: a.includeResult,
  }
}

function writeRules(c, p, a, next, record) {
  return writeQueue(c, p, a, (draft, log, onCommit) => {
    draft.completionRules = next
    onCommit(() => {
      p.completionRules = next
    })
    return record(log)
  })
}

export function changeCompletionRule(c, p, a) {
  check(!c.runtimeWrites.hold(p), 'Retry saving project activity before changing rules.')
  const from = endpoint(c, p, a.from)
  const to = endpoint(c, p, a.to)
  const rules = p.completionRules ?? []
  const matches = rules.filter((r) => r.from === a.from && r.to === a.to)
  const current = matches[0]
  check(matches.length <= 1, changedConnection)
  reviewPair(a, from, to, current)
  const next = rules.filter((r) => r !== current)
  let rule
  if (a.remove === true) check(current, 'No rule to remove.')
  else {
    rule = reviewedRule(a, from, to, (w) => validAccount(c, w), current)
    next.push(rule)
  }
  return writeRules(c, p, a, next, (log) => {
    const verb = !rule
      ? 'Removed'
      : rule.paused && !current?.paused
        ? 'Paused'
        : !rule.paused && current?.paused
          ? 'Resumed'
          : current
            ? 'Updated'
            : 'Added'
    log(from.id, 'settings', verb + ' completion rule from ' + from.name + ' to ' + to.name)
    return rule?.id ?? current.id
  })
}

// A portable team contains up to 100 members and one rule per directed pair.
const members = 100
const batchFields = new Set(['type', 'project', 'key', 'rules'])
const createFields = new Set([
  'from',
  'to',
  'endpoints',
  'expectedRule',
  'note',
  'includeResult',
  'defer',
  'titleContains',
])
const pair = ({ from, to }) => JSON.stringify([from, to])

export function createCompletionRules(c, p, a) {
  check(!c.runtimeWrites.hold(p), 'Retry saving project activity before changing rules.')
  check(
    Object.keys(a).every((key) => batchFields.has(key)) &&
      Array.isArray(a.rules) &&
      a.rules.length >= 2 &&
      a.rules.length <= members * (members - 1),
    'Review at least two new connections for a team of up to 100 agents.',
  )
  // A dense template may reuse each endpoint many times. Index all roster
  // collisions (including archived records) and existing connections once.
  const workers = new Map()
  for (const worker of p.workers)
    if (identifier(worker.id)) workers.set(worker.id, workers.has(worker.id) ? undefined : worker)
  const accounts = new Map()
  function approved(worker) {
    if (!accounts.has(worker)) accounts.set(worker, validAccount(c, worker))
    return accounts.get(worker)
  }
  const existing = p.completionRules ?? []
  const routes = new Set(existing.map(pair))
  const additions = []
  for (const row of a.rules) {
    check(
      row &&
        typeof row === 'object' &&
        !Array.isArray(row) &&
        Object.keys(row).every((key) => createFields.has(key)) &&
        row.expectedRule === null,
      'Only new, active completion rules can be saved together.',
    )
    const from = endpoint(c, p, row.from, workers)
    const to = endpoint(c, p, row.to, workers)
    reviewPair(row, from, to)
    const route = pair(row)
    check(!routes.has(route), 'A connection already exists or occurs twice. Review the latest team rules.')
    routes.add(route)
    additions.push(reviewedRule(row, from, to, approved))
    check(accounts.size <= members, 'Choose connections between at most 100 agents.')
  }
  return writeRules(c, p, a, existing.concat(additions), (log) => {
    log(null, 'settings', 'Added ' + additions.length + ' completion rules')
    return additions.map((rule) => rule.id)
  })
}

// Run only at the transition to completed, never on a message-only turn
// or snapshot refresh. The caller commits notices with the result itself.
export function completionMessages(c, p, t, log) {
  const rules = completionCandidates(p, t)
  if (!rules.length || t.status !== 'completed' || t.planOnly || t.proposal) return []
  const sender = endpoint(c, p, t.worker)
  if (!sender || p.tasks.filter((row) => row.id === t.id).length !== 1) return []
  // Reserve both current and original IDs across all directions. A damaged
  // copy, even paused or filtered, cannot share another rule's authority.
  const owners = new Map()
  const directed = new Map()
  for (const rule of rules) {
    if (!rule) continue
    for (const key of [rule.id, rule.origin]) {
      if (key !== undefined && owners.get(key) !== rule) owners.set(key, owners.has(key) ? null : rule)
    }
    if (rule !== t.completionUpdate && rule.from !== sender.id) continue
    directed.set(rule.to, directed.has(rule.to) ? null : rule)
  }
  const messages = []
  for (const rule of directed.values()) {
    if (
      !rule ||
      !identifier(rule.id) ||
      owners.get(rule.id) !== rule ||
      (rule.origin !== undefined && (!identifier(rule.origin) || owners.get(rule.origin) !== rule)) ||
      (rule.paused !== undefined && typeof rule.paused !== 'boolean') ||
      !validSettings(rule)
    ) {
      log(sender.id, 'task', 'Skipped automatic update', t.id, 'The connection is invalid or duplicated.')
      continue
    }
    const once = rule === t.completionUpdate
    if (once && !validSavedUpdate(p, t, rule)) {
      log(sender.id, 'task', 'Skipped automatic update', t.id, 'The one-time update changed.')
      continue
    }
    if (rule.paused || rule.from !== sender.id || rule.to === sender.id) continue
    if (!matchesCompletionTitle(t.title, rule.titleContains)) continue
    const recipient = endpoint(c, p, rule.to)
    const origin = rule.origin ?? rule.id
    // Keep the existing task event. Only a uniquely addressed standing
    // rule can attach a link, never arbitrary queue text or report content.
    function skip(target, reason, detail) {
      const { to, fromAccount, toAccount } = rule
      const linked =
        !once &&
        identifier(to) &&
        (target || !p.workers.some((w) => w.id === to)) &&
        [fromAccount, toAccount].every((id) => typeof id === 'string' && accountPattern.test(id))
      log(
        sender.id,
        'task',
        'Skipped automatic update' + (target?.name ? ' to ' + target.name : ''),
        t.id,
        detail,
        linked ? { rule: rule.id, origin, to, fromAccount, toAccount, reason } : undefined,
      )
    }
    if (!recipient) {
      const target = uniqueWorker(p, rule.to)
      if (c.archiving.has(target)) skip(target, 'archive', 'The recipient was being archived.')
      else skip(target, 'recipient', 'The recipient was unavailable.')
      continue
    }
    if (p.messages.some((m) => m.completionRule === origin && m.task === t.id)) continue
    if (
      !ruleAccountsMatch(rule, sender, recipient) ||
      !validAccount(c, sender) ||
      !validAccount(c, recipient)
    ) {
      const changed = accountId(sender) !== rule.fromAccount || accountId(recipient) !== rule.toAccount
      skip(
        recipient,
        changed ? 'account-changed' : 'accounts',
        once ? 'Review the accounts on the one-time update.' : 'Review the accounts on the completion rule.',
      )
      continue
    }
    const message = {
      id: id(),
      from: sender.id,
      to: recipient.id,
      kind: 'message',
      state: 'sent',
      task: t.id,
      at: Date.now(),
      completionRule: origin,
      ...(once && { oneTime: true }),
      fromAccount: rule.fromAccount,
      toAccount: rule.toAccount,
      ...(rule.defer && { defer: true }),
      text: completionText(rule, t),
    }
    try {
      checkDeferred(p, recipient.id, message)
    } catch (error) {
      skip(recipient, error instanceof DeferredQueueLimit ? 'queue-full' : 'queue', error.message)
      continue
    }
    tagUsageMessage(p, message)
    messages.push(message)
    log(sender.id, 'message', 'Queued automatic update to ' + recipient.name, message.id)
  }
  return messages
}
