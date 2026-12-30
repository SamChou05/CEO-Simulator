import { uniqueWorker } from './worker-location.mjs'
import { requestDigest as signature } from './request-digest.mjs'
import { revokeLead } from './delegation-policy.mjs'
import { matchesDefaults } from './project-defaults.mjs'
import { saveDraft } from './runtime-writes.mjs'
import { sent } from './delivery.mjs'
import { openIssue, owner, terminal } from './scheduling.mjs'
import { id } from './store.mjs'
import { roleModelChoices } from './turn-settings.mjs'
import { check } from './validation.mjs'
import { setWorkerGoal } from './worker-goals.mjs'
import {
  checkDelegationChoice,
  newWorker,
  projectPreferences,
  receivesDelegation,
  reserveRestoreName,
  validateWorkerAccount,
  workerAccount,
  workerFields,
} from './worker-profiles.mjs'

const actions = new Set([
  'worker',
  'editWorker',
  'workerGoal',
  'accountRecommendations',
  'limits',
  'archive',
  'restore',
])
export const isProfileWrite = (type) => actions.has(type)
const reviewsPolicy = (a) =>
  a.type === 'limits' && (Object.hasOwn(a, 'effortPolicy') || a.expectedDefaults?.effortPolicy !== undefined)
const roleFields = ['leadModel', 'workerModel']
const reviewsRoleModels = (a) =>
  a.type === 'limits' &&
  roleFields.some((key) => Object.hasOwn(a, key) || a.expectedDefaults?.[key] !== undefined)
const reviewsRolePreferences = (a) =>
  a.type === 'accountRecommendations' && Object.hasOwn(a, 'rolePreferences')

// The same transport key must never confirm a different creation request,
// especially a different source reply. Hash names and instructions instead
// of duplicating them in the receipt log.
const pending = new WeakMap()
export function trackProfileWrite(run, a) {
  if (isProfileWrite(a.type)) pending.set(run, signature(a))
}

// A second tab may use a different transport key for the same approval.
export const specialistRequest = ({ key, ...fields }) => signature(fields)

export function checkProfileReplay(a, receipt, run) {
  const hash = run ? pending.get(run) : receipt.profileRequest
  const conflict = 'This request key belongs to a different action. Review the agent and try again.'
  // Legacy worker receipts may have hashed a suggestion they never applied.
  if (Object.hasOwn(a, 'specialistFor'))
    check(
      a.type === 'worker' &&
        hash &&
        hash === signature(a) &&
        (run || receipt.specialistRequest === specialistRequest(a)),
      'This request cannot confirm the proposed specialist. Check the existing agent and review the proposal.',
    )
  // A legacy server could hash policy fields without applying or checking them.
  if (reviewsPolicy(a))
    check(
      hash && (run || receipt.profilePolicy === true),
      'This request key cannot confirm the effort policy. Review the current project defaults.',
    )
  if (reviewsRoleModels(a))
    check(
      hash && (run || receipt.profileRoleModels === true),
      'This request key cannot confirm the role models. Review the current project defaults.',
    )
  if (reviewsRolePreferences(a)) check(hash && (run || receipt.profileRolePreferences === true), conflict)
  // Earlier versions ignored unknown accountId fields even when hashing
  // the whole action. Only a new, account-aware receipt proves selection.
  if (Object.hasOwn(a, 'accountId'))
    check(
      a.type === 'worker' &&
        typeof a.accountId === 'string' &&
        hash &&
        (run || receipt.profileAccount === a.accountId),
      conflict,
    )
  if (Object.hasOwn(a, 'modules')) check(hash && (run || receipt.profileModules === true), conflict)
  if (hash) check(isProfileWrite(a.type) && hash === signature(a), conflict)
  // Guard actions where an unbound receipt cannot establish the target.
  else {
    const guarded =
      a.type === 'accountRecommendations' ||
      a.type === 'archive' ||
      a.type === 'restore' ||
      (a.type === 'editWorker' && a.expectedProfileRevision !== undefined)
    check(
      !a.forkPoint && a.parentThread === undefined && !guarded && !(run && isProfileWrite(a.type)),
      conflict,
    )
  }
}

const profileReceipt = (a, result) => ({
  result,
  profileRequest: signature(a),
  ...(a.modules && { profileModules: true }),
  ...(a.specialistFor && { specialistRequest: specialistRequest(a) }),
  ...(a.type === 'worker' && a.accountId && { profileAccount: a.accountId }),
  ...(reviewsPolicy(a) && { profilePolicy: true }),
  ...(reviewsRoleModels(a) && { profileRoleModels: true }),
  ...(reviewsRolePreferences(a) && { profileRolePreferences: true }),
})

function event(worker, text, detail) {
  return {
    id: id(),
    at: Date.now(),
    kind: worker ? 'worker' : 'settings',
    text,
    worker,
    ref: worker ?? undefined,
    detail,
  }
}

// Profile changes can transfer authority, change future turn settings or
// install standing instructions. Save those changes, their events and the
// request receipt together before notifying listeners or granting authority.
function commit(c, p, a, result, changes, events) {
  const op = 'action:' + a.key.trim()
  const receipt = profileReceipt(a, result)
  const draft = {
    ...p,
    ...changes,
    calls: { ...p.calls, [op]: receipt },
    events: [...events].reverse().concat(p.events).slice(0, 200),
  }
  saveDraft(c, p, draft, events)
  p.calls[op] = receipt
  p.events = draft.events
}

// Persist the alias without creating another agent or another activity entry.
export function replaySpecialist(c, p, a, workerId) {
  commit(c, p, a, workerId, {}, [])
  return workerId
}

// This list authorizes suggestions only. It is independent of defaults,
// mission authority and worker bindings. Keep a revision even when disabled.
export function saveRecommendations(c, p, a) {
  check(!p.demo, 'Choose a real project to approve accounts.')
  check(!c.runtimeWrites.hold(p), 'Retry saving the project before changing recommendations.')
  const revision = p.accountRecommendations?.revision ?? 0
  check(
    Number.isSafeInteger(revision) &&
      revision >= 0 &&
      revision < Number.MAX_SAFE_INTEGER &&
      a.expectedRevision === revision,
    'The account order changed. Review the current order.',
  )
  const accounts = c.modelCatalog().accounts ?? []
  check(Array.isArray(a.order) && a.order.length <= accounts.length, 'Review the approved account list.')
  const approved = new Map()
  const order = []
  for (const entry of a.order) {
    const account = accounts.filter((row) => row.id === entry?.id)
    check(
      entry &&
        Object.keys(entry).length === 2 &&
        account.length === 1 &&
        account[0].name === entry.name &&
        !approved.has(entry.id),
      'Approve each configured account once. Review missing or renamed accounts.',
    )
    approved.set(entry.id, entry.name)
    order.push({ id: entry.id, name: entry.name })
  }
  // A full replacement can clear both preferences with {}. An older editor
  // only sends the order, so keep preferences for unchanged approvals.
  const previous = p.accountRecommendations
  const explicit = reviewsRolePreferences(a)
  const choices = explicit ? a.rolePreferences : (previous?.rolePreferences ?? {})
  check(choices && typeof choices === 'object' && !Array.isArray(choices), 'Review the role preferences.')
  const rolePreferences = {}
  for (const [role, id] of Object.entries(choices)) {
    if (!explicit && !previous.order.some((row) => row.id === id && row.name === approved.get(id))) continue
    check(
      (role === 'lead' || role === 'worker') && typeof id === 'string' && approved.has(id),
      'Choose an approved account for each role preference.',
    )
    rolePreferences[role] = id
  }
  const accountRecommendations = {
    revision: revision + 1,
    order,
    ...(Object.keys(rolePreferences).length && { rolePreferences }),
  }
  const text = order.length
    ? 'Updated mission account recommendations'
    : 'Disabled mission account recommendations'
  commit(c, p, a, undefined, { accountRecommendations }, [event(null, text)])
  p.accountRecommendations = accountRecommendations
  c.changed()
}

export function saveDefaults(c, p, a) {
  const policy = Object.hasOwn(a, 'effortPolicy')
  const models = roleFields.some((key) => Object.hasOwn(a, key))
  if (policy || models) check(!p.demo, 'Choose a real project to set a role effort policy.')
  if (policy)
    check(
      ['off', 'medium', 'high'].includes(a.effortPolicy),
      'Choose Off, Medium or High for the project effort policy.',
    )
  check(
    (!policy && !models && a.expectedDefaults === undefined) || matchesDefaults(p, a.expectedDefaults),
    'Project defaults changed. Reload the current defaults before saving.',
  )
  check(Number.isSafeInteger(a.workerLimit) && a.workerLimit >= 0, 'Enter a nonnegative worker limit')
  const catalog = c.modelCatalog()
  const next = { ...projectPreferences(p, a, catalog), workerLimit: a.workerLimit }
  if (policy) next.effortPolicy = a.effortPolicy
  if (models) {
    check(
      ['medium', 'high'].includes(next.effortPolicy ?? p.effortPolicy),
      'Enable the role effort policy to set role models.',
    )
    const choices = roleModelChoices({ ...catalog, online: c.client.online, signedIn: c.client.signedIn })
    for (const field of roleFields) {
      if (!Object.hasOwn(a, field)) continue
      const value = a[field]
      check(
        typeof value === 'string' && (!value || value === p[field] || choices.includes(value)),
        'Choose a role model available on a connected account or inherit the default.',
      )
      next[field] = value
    }
  }
  // Turning off the policy must also clear overrides, even while disconnected.
  if (next.effortPolicy === 'off') {
    for (const field of roleFields) if (p[field]) next[field] = ''
  }
  if (a.isolated !== undefined) next.isolated = !p.demo && !!a.isolated
  if (a.defaultReview !== undefined) next.defaultReview = !!a.defaultReview
  const text =
    models && (p.workerLimit ?? 0) === a.workerLimit
      ? 'Updated project role models'
      : a.workerLimit
        ? 'Set lead worker limit to ' + a.workerLimit
        : 'Disabled worker creation by the lead'
  const detail =
    policy && (p.effortPolicy ?? 'off') !== a.effortPolicy
      ? a.effortPolicy === 'off'
        ? 'Disabled the project effort policy'
        : 'Worker effort policy · ' + a.effortPolicy
      : undefined
  commit(c, p, a, undefined, next, [event(null, text, detail)])
  Object.assign(p, next)
  c.changed()
}

export function saveGoal(c, p, a) {
  const matches = p.workers.filter((w) => w.id === a.worker)
  check(matches.length === 1, 'Choose one active agent by ID.')
  const [worker] = matches
  check(!worker.archived && !c.archiving.has(worker), 'Restore the agent before setting its goal.')
  const next = { ...worker }
  const changed = setWorkerGoal(next, a)
  const events = []
  if (changed)
    events.push(
      event(worker.id, (next.goal.text ? 'Updated' : 'Cleared') + ' worker goal · v' + next.goal.revision),
    )
  commit(c, p, a, worker.id, { workers: p.workers.map((w) => (w === worker ? next : w)) }, events)
  if (changed) worker.goal = next.goal
  c.changed()
  return worker.id
}

function profileRevision(worker) {
  const revision = worker.profileRevision === undefined ? 0 : worker.profileRevision
  check(
    Number.isSafeInteger(revision) && revision >= 0 && revision < Number.MAX_SAFE_INTEGER,
    'This agent’s saved profile revision is invalid.',
  )
  return revision
}

function writeWorker(c, p, a, worker, fields, events) {
  const creating = a.type === 'worker'
  const revoke = (w) => (fields.lead ? w !== worker : w === worker)
  const workers = p.workers.map((w) => {
    if (w !== worker && !revoke(w)) return w
    const next = { ...w, ...(w === worker && fields) }
    if (revoke(w)) {
      // Promoting or creating a lead also edits the previous lead's profile.
      if (w !== worker && w.lead) next.profileRevision = profileRevision(w) + 1
      if (w.run) next.run = { ...w.run }
      revokeLead(next)
    }
    return next
  })
  if (creating) workers.push(worker)
  commit(c, p, a, worker.id, { workers }, events)

  // Live RPC requests refer to these exact worker and run objects.
  for (const [index, w] of p.workers.entries()) {
    if (!revoke(w)) continue
    if (w !== worker && w.lead) w.profileRevision = workers[index].profileRevision
    revokeLead(w)
  }
  if (creating) p.workers.push(worker)
  else Object.assign(worker, fields)
  c.changed()
  return worker
}

// A fresh subthread is a separate conversation. The link only groups it
// in navigation. Validate again after any asynchronous worktree creation.
export function threadParent(c, p, a) {
  if (a.parentThread === undefined) return
  const parent = uniqueWorker(p, a.parentThread)
  check(
    a.type === 'worker' &&
      !a.fork &&
      !a.forkPoint &&
      !a.importId &&
      !a.specialistFor &&
      parent &&
      !parent.archived &&
      !c.archiving.has(parent),
    'Choose one active parent thread in this project.',
  )
  return parent
}

export function registerWorker(c, p, a, extra, isolated = false) {
  const parent = threadParent(c, p, a)
  const accountId = validateWorkerAccount(c, p, a)
  const catalog = c.modelCatalog({ accountId })
  if (catalog.provider === 'claude')
    check(!isolated && !Object.keys(extra ?? {}).length, 'Claude agents require a new text-only thread.')
  const worker = newWorker(p, a, catalog, {
    ...extra,
    ...((a.fork || parent) && { parentThread: a.fork || parent.id }),
    ...((a.accountId || accountId !== 'default') && { accountId }),
  })
  workerAccount(c, worker)
  const text = a.fork
    ? 'Forked from ' + owner(p, a.fork).name
    : a.importId
      ? 'Imported Codex thread'
      : parent
        ? 'Started a subthread of ' + parent.name
        : 'Joined the project'
  const events = [event(worker.id, text)]
  if (isolated) events.push(event(worker.id, 'Created isolated checkout ' + worker.branch, worker.cwd))
  return writeWorker(c, p, a, worker, worker, events)
}

function editFields(c, p, a, w) {
  check(!c.archiving.has(w), 'Wait for the archive or restore to finish.')
  const revision = profileRevision(w)
  if (a.expectedProfileRevision !== undefined) {
    const matches = p.workers.filter((row) => row.id === a.id)
    check(
      c.projects.includes(p) &&
        typeof a.id === 'string' &&
        a.id.trim() &&
        matches.length === 1 &&
        matches[0] === w,
      'Choose one active agent by ID.',
    )
    check(!w.archived, 'Restore the agent before editing its profile.')
    check(
      a.expectedProfileRevision === revision,
      'This agent’s profile changed. Review the latest profile before saving.',
    )
  }
  // Legacy saves still invalidate every open versioned editor.
  return { ...workerFields(p, a, c.modelCatalog(w), w), profileRevision: revision + 1 }
}

const renaming = new WeakSet()

export async function editWorker(c, p, a) {
  const w = owner(p, a.id)
  const accountId = validateWorkerAccount(c, p, a)
  let fields = editFields(c, p, a, w)
  const rename = w.codex && w.name !== fields.name
  const threadId = w.codex
  const connection = c.connectionFor(w)
  const previous = receivesDelegation(w)
  if (rename) {
    check(!renaming.has(w), 'Another rename is in progress. Review the agent when it finishes.')
    renaming.add(w)
    try {
      await c.client.rpc('thread/name/set', { threadId, name: fields.name })
    } finally {
      renaming.delete(w)
    }
  }
  try {
    if (rename) {
      check(
        p.workers.includes(w) &&
          w.codex === threadId &&
          connection === c.connectionFor(w) &&
          validateWorkerAccount(c, p, a) === accountId,
        'The Codex connection or agent changed. Review the profile before saving.',
      )
      if (fields.receiveDelegation !== undefined) checkDelegationChoice(w, previous)
      // Recheck the profile, name, lead transfer and model after the RPC.
      fields = editFields(c, p, a, w)
    }
    writeWorker(c, p, a, w, fields, [event(w.id, 'Updated worker profile')])
  } catch (error) {
    // A rollback rename could overwrite another client's choice.
    if (rename) throw new Error(error.message + ' Codex already accepted the thread name.', { cause: error })
    throw error
  }
  return w.id
}

function checkArchive(p, w) {
  check(
    !p.workers.some((source) => source.run?.move === w.id),
    'Wait for the pending reassignment before archiving this worker.',
  )
  check(
    !w.run && !openIssue(p, w.id) && !p.tasks.some((t) => t.worker === w.id && !terminal(t)),
    'Cancel or reassign open work before archiving this worker.',
  )
  check(
    !sent(p, w.id).length &&
      !p.messages.some(
        (m) =>
          m.kind === 'question' && m.state !== 'acted' && !m.dismissed && (m.from === w.id || m.to === w.id),
      ),
    'Resolve outstanding messages first.',
  )
}

export async function setArchived(c, p, a) {
  const w = owner(p, a.id)
  check(w.provider !== 'claude', 'Claude agents do not support thread archive or restore.')
  const archive = a.type === 'archive'
  // An opposite request during the RPC still sees the old state.
  check(!c.archiving.has(w), 'Thread is already being updated')
  if (!!w.archived === archive) {
    commit(c, p, a, undefined, {}, [])
    return
  }
  if (archive) checkArchive(p, w)
  else workerFields(p, w, c.modelCatalog(w), w)

  // Validate a possible demotion before accepting the remote side effect.
  // Another lead can take over while the restore is pending.
  const demotion = !archive && w.lead ? { lead: false, profileRevision: profileRevision(w) + 1 } : undefined
  const threadId = w.codex
  if (threadId) {
    workerAccount(c, w)
    check(!c.runtimeWrites.hold(p), 'Retry saving this project before changing Codex threads.')
    c.archiving.add(w)
    const release = archive ? undefined : reserveRestoreName(w)
    try {
      await c.client.rpc(archive ? 'thread/archive' : 'thread/unarchive', { threadId })
    } finally {
      release?.()
      c.archiving.delete(w)
    }
    c.loaded.delete(threadId)
  }

  const fields = { archived: archive }
  if (demotion && w.lead && p.workers.some((x) => x !== w && x.lead && !x.archived))
    Object.assign(fields, demotion)
  const change = event(w.id, archive ? 'Archived thread' : 'Restored thread')
  // A later restore must not silently re-enable automatic sharing.
  const rules =
    archive && p.completionRules
      ? { completionRules: p.completionRules.filter((r) => r.from !== w.id && r.to !== w.id) }
      : {}
  // An override covers the assignment's other standing rules too. Keep it
  // explicitly off after revocation. Active turns retain their task objects.
  const revoked = new Set()
  if (archive)
    for (const task of p.tasks) {
      const choice = task.completionUpdate
      if (!terminal(task) && choice?.mode === 'once' && (choice.from === w.id || choice.to === w.id))
        revoked.add(task)
    }
  function publish() {
    Object.assign(w, fields)
    Object.assign(p, rules)
    for (const task of revoked) task.completionUpdate = { mode: 'off' }
  }
  if (threadId) {
    // Acknowledged Codex state cannot be rolled back. Retain the receipt
    // under the project's storage hold until the full observation is saved.
    publish()
    p.calls['action:' + a.key.trim()] = profileReceipt(a, w.id)
    c.observe(p, change)
  } else {
    const workers = p.workers.map((row) => (row === w ? { ...row, ...fields } : row))
    const changes = { workers, ...rules }
    if (revoked.size)
      changes.tasks = p.tasks.map((t) => (revoked.has(t) ? { ...t, completionUpdate: { mode: 'off' } } : t))
    commit(c, p, a, w.id, changes, [change])
    publish()
    c.changed()
  }
  return w.id
}
