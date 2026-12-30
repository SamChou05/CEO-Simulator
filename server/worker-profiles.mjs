import { defaultModules, moduleIssue, noCheckout } from './agent-modules.mjs'
import { requestDigest } from './request-digest.mjs'
import { isAbsolute } from 'node:path'
import { accountId as storedAccount, accountPattern, belongsTo } from './accounts/routing.mjs'
import { receivesDelegation } from './delegation-target.mjs'
import { id } from './store.mjs'
import { uniqueWorker } from './worker-location.mjs'
import { supportsSafeMode } from './providers/claude/stream.mjs'
import { fixedClaudeSettings, modelForAccount } from './turn-settings.mjs'
import { check, required } from './validation.mjs'

// A thread ID can route an RPC to a different connection. Never trust that
// routing alone for a stored worker, an import or a newly returned thread.
export function checkThreadAccount(c, accountId, threadId) {
  check(
    typeof threadId === 'string' && belongsTo(c.client, threadId, accountId),
    'This thread does not belong to the selected Codex account.',
  )
}

export const accountChangedNotice = 'The Codex sign-in changed. Reconnect the original account and try again.'

const unavailable = 'This Codex account is unavailable. Check the connection and try again.'

function accountTransport(c, accountId) {
  check(typeof accountId === 'string' && accountId && accountId === accountId.trim(), unavailable)
  if (accountId !== 'default') check(c.client.forAccount?.(accountId), unavailable)
  return c.transport({ accountId })
}

// Account IDs can be reused after a restart. Legacy workers were Codex-only.
export function workerAccount(c, w) {
  const accountId = storedAccount(w)
  const client = accountTransport(c, accountId)
  check(!client.accountChanged, accountChangedNotice)
  const { provider = 'codex' } = w
  check(
    (provider === 'codex' || provider === 'claude') &&
      provider === (client.provider === undefined ? 'codex' : client.provider),
    'The provider for this agent’s account changed. Review the connection.',
  )
  if (w.codex) checkThreadAccount(c, accountId, w.codex)
  return accountId
}

function checkClaudeCreation(c, p, a, client) {
  check(
    a.type === 'worker' &&
      typeof a.accountId === 'string' &&
      accountPattern.test(a.accountId) &&
      a.accountId !== 'default' &&
      !a.accountId.startsWith('codex_') &&
      !p.demo &&
      a.fork === undefined &&
      a.forkPoint === undefined &&
      a.importId === undefined &&
      a.specialistFor === undefined &&
      !(a.isolated ?? p.isolated),
    'Choose a new Claude agent without an import, fork or isolated checkout.',
  )
  check(!p.effortPolicy || p.effortPolicy === 'off', 'Claude requires the project effort policy to be off.')
  check(
    (a.lead === undefined || a.lead === false) && a.receiveDelegation === false,
    'A Claude agent cannot be a lead or receive automatic delegation.',
  )
  const binding = client.claudeBinding?.()
  check(
    binding &&
      binding.accountId === a.accountId &&
      binding.threadId === null &&
      typeof binding.cwd === 'string' &&
      isAbsolute(binding.cwd) &&
      binding.status === 'signed-in' &&
      supportsSafeMode(binding.version) &&
      binding.busy === false &&
      binding.retired === false &&
      binding.model === a.model &&
      binding.effort === a.effort &&
      fixedClaudeSettings(a, c.modelCatalog({ accountId: a.accountId })),
    'Choose the configured model and Medium or High effort on an available, unused Claude account.',
  )
  check(
    !c.projects.some((project) => project.workers.some((w) => storedAccount(w) === a.accountId)),
    'This Claude account already belongs to an agent.',
  )
}

// Resolve fork identity from the saved source, never a value echoed by a form.
// Legacy implicit-default profiles can still be prepared while disconnected.
export function validateWorkerAccount(c, p, a) {
  check(!Object.hasOwn(a, 'provider'), 'Choose an account to determine the provider.')
  const explicit = Object.hasOwn(a, 'accountId')
  const editing = a.type === 'editWorker'
  const importing = a.importId !== undefined
  if (explicit || importing) {
    check(
      a.type === 'worker' && !p.demo && a.fork === undefined && a.forkPoint === undefined,
      'Choose a Codex account only when creating or importing an agent.',
    )
    if (explicit) check(typeof a.accountId === 'string', unavailable)
  }
  let accountId = explicit ? a.accountId : 'default'
  if (importing) {
    check(
      (!explicit || a.accountId !== 'default') && typeof a.importId === 'string' && a.importId.trim(),
      'Choose a thread from the selected Codex account to import.',
    )
    checkThreadAccount(c, accountId, a.importId)
  }
  if (editing || a.fork) {
    const matches = p.workers.filter((w) => w.id === (editing ? a.id : a.fork))
    check(matches.length === 1, 'Choose one active agent by ID.')
    check(matches[0].provider !== 'claude', 'Claude agent profiles cannot be edited or forked.')
    accountId = workerAccount(c, matches[0])
    if (editing) return accountId
  }
  const client = accountTransport(c, accountId)
  if (Object.hasOwn(a, 'expectedProvider'))
    check(
      explicit && a.expectedProvider === (client.provider ?? 'codex'),
      'The provider for this account changed. Review the connection.',
    )
  if (explicit || importing) check(!client.accountChanged, accountChangedNotice)
  if (explicit || accountId !== 'default' || (importing && c.client.forAccount))
    check(client?.online && client.signedIn, unavailable)
  if (client.provider === 'claude') checkClaudeCreation(c, p, a, client)
  else check(client.provider === undefined || client.provider === 'codex', unavailable)
  return accountId
}

// Resolve an inherited model for validation only. A blank saved model must
// still follow future defaults. Preserve unchanged choices on older workers.
function preferences(a, existing = {}, catalog, project = {}) {
  const model = a.model ?? existing.model ?? ''
  const effort = a.effort ?? existing.effort ?? ''
  check(typeof model === 'string' && typeof effort === 'string', 'Model and effort must be text')
  const effective = modelForAccount(project, { model, lead: !!a.lead, accountId: catalog.accountId }, catalog)
  const selected = catalog.models?.find((x) => x.id === effective)
  check(!model || selected || existing.model === model, 'Choose a model from the current Codex account')
  check(
    !effort ||
      selected?.efforts?.includes(effort) ||
      (effort === existing.effort && model === existing.model),
    'Choose a supported reasoning effort',
  )
  return { model, effort }
}

export function projectPreferences(p, a, catalog) {
  return preferences(a, p, catalog)
}

export function checkLead(p, a) {
  if (a.expectedLeadId === undefined) return
  const current = p.workers.find((w) => w.lead && !w.archived)
  check(
    (current?.id ?? null) === a.expectedLeadId,
    'The project lead changed. Review the current lead before saving.',
  )
}

export { receivesDelegation }

export function checkDelegationChoice(worker, expected) {
  check(
    worker && receivesDelegation(worker) === expected,
    'This agent’s delegation setting changed. Review the current setting before saving.',
  )
}

// A remote restore must keep its name available until Codex replies. The
// worker stays archived for dispatch and delegation throughout the request.
const restoring = new WeakSet()
export function reserveRestoreName(w) {
  restoring.add(w)
  return () => restoring.delete(w)
}

export function workerFields(p, a, catalog, except) {
  // Called both before asynchronous setup and at insertion. A different
  // tab may have installed a new lead while a thread was being prepared.
  checkLead(p, a)
  const claude = catalog.provider === 'claude'
  if (claude) {
    check(
      !except &&
        a.type === 'worker' &&
        a.accountId === catalog.accountId &&
        a.accountId &&
        (a.lead === undefined || a.lead === false) &&
        a.receiveDelegation === false,
      'A Claude agent cannot be a lead or receive automatic delegation.',
    )
    check(fixedClaudeSettings(a, catalog), 'Choose the configured Claude model and Medium or High effort.')
  }
  check(
    a.receiveDelegation === undefined || typeof a.receiveDelegation === 'boolean',
    'Choose whether this agent receives assignments from the lead.',
  )
  if (a.expectedReceiveDelegation !== undefined) checkDelegationChoice(except, a.expectedReceiveDelegation)
  const name = required(a.name, 'Name')
  check(
    !p.workers.some(
      (x) =>
        x !== except &&
        (!x.archived || restoring.has(x)) &&
        (x.name.toLowerCase() === name.toLowerCase() || x.id === name),
    ),
    'A worker with this name already exists',
  )
  const role = required(a.role, 'Responsibility')
  const skin = Number(a.skin ?? p.workers.length % 5)
  check(Number.isInteger(skin) && skin >= 0 && skin < 256, 'Choose an avatar')
  // A native fork retains its tool registration. Never let an editor or
  // fork escalate that registration or replace a pinned skill in place.
  const inherited = except ?? (a.fork && uniqueWorker(p, a.fork))
  if (a.modules !== undefined && a !== except)
    check(
      !inherited && a.type === 'worker' && !a.importId && !a.specialistFor && !claude,
      'Choose modules on a new Codex agent. Existing threads keep their original modules.',
    )
  const modules = inherited
    ? inherited.modules
    : a.modules === undefined && p.noRepository && !claude
      ? defaultModules(true)
      : a.modules
  if (p.noRepository && !claude)
    check(noCheckout({ modules }) && !a.importId, 'This project has no repository. Choose No checkout.')
  if (noCheckout({ modules }))
    check(
      !a.isolated && !a.importId && !a.forkPoint,
      'A no-checkout agent needs a fresh conversation or a full thread fork without a worktree.',
    )
  if (modules !== undefined) {
    const issue = moduleIssue(modules)
    check(!issue, issue)
  }
  const instructions = a.instructions ?? except?.instructions ?? ''
  check(typeof instructions === 'string', 'Instructions must be text')
  const settings = preferences(a, except, catalog, p)
  const definition = { role, instructions: instructions.trim(), ...settings }
  return {
    ...(claude && { provider: 'claude' }),
    name,
    skin,
    lead: !!a.lead,
    // Older editors omit this field. Never overwrite a later opt-out on save.
    ...(a.receiveDelegation !== undefined && { receiveDelegation: a.receiveDelegation }),
    ...definition,
    ...(modules && {
      modules: structuredClone(modules),
      definitionRevision: requestDigest({ harness: 'codex', ...definition, modules }),
    }),
  }
}

export function newWorker(p, a, catalog, extra = {}) {
  const w = { receiveDelegation: true, ...workerFields(p, a, catalog), id: a.key || id(), chat: [], ...extra }
  check(!p.workers.some((x) => x.id === w.id), 'Worker already exists')
  return w
}

export function pickActive(p, key, archiving) {
  check(typeof key === 'string' && key.trim(), 'Choose an active thread')
  // Even an archived ID takes precedence over a different agent's display name.
  let worker = p.workers.find((w) => w.id === key)
  if (!worker) {
    const name = key.toLowerCase()
    const matches = p.workers.filter(
      (w) => !w.archived && typeof w.name === 'string' && w.name.toLowerCase() === name,
    )
    check(matches.length <= 1, 'Multiple threads share this name. Choose a thread by ID.')
    worker = matches[0]
  }
  check(worker && !worker.archived && !archiving.has(worker), 'Choose an active thread')
  // The queue stores only the ID, even when the caller supplied a unique name.
  check(uniqueWorker(p, worker.id) === worker, 'Choose an active thread with a unique ID.')
  return worker
}

export function availableSlots(p, pendingCount) {
  return Math.max(0, (p.workerLimit || 0) - p.workers.filter((w) => !w.archived).length - pendingCount)
}
