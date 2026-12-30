import type { SavedDraft } from './useTaskDraft'
import type { Account, Project, Snapshot, Worker } from './types'
import type { Draft } from './firstAssignmentRecovery'
import { turnAccount } from './work/threadAccount'
import { matchesDefaults } from '../server/project-defaults.mjs'

export function firstTarget(p: Project, accounts: Account[]) {
  const matches = accounts.filter((a) => a.id === 'default')
  const profile = matches.length === 1 && matches[0]
  return {
    branch: p.branch,
    standalone: !!p.noRepository,
    account:
      profile &&
      (profile.provider ?? 'codex') === 'codex' &&
      !profile.accountChanged &&
      !profile.defaultHomeChanged &&
      !profile.loginReview
        ? profile.name || 'Default'
        : null,
  }
}

// Keep the edited form separate from its original prompt. References, tool
// output, attachments and server responses must never be copied into this row.
export type TaskEdit = Pick<
  SavedDraft,
  | 'worker'
  | 'reviewedOwner'
  | 'content'
  | 'planOnly'
  | 'requireCheck'
  | 'deps'
  | 'codeDeps'
  | 'decisionRefs'
  | 'turnCeiling'
  | 'completionUpdate'
  | 'delegate'
  | 'policy'
  | 'checkAfterDelegationFor'
  | 'claudeHandoff'
> & {
  receipt?: { key: string; signature: string }
  omittedReference?: boolean
}

export type TaskHandoff = {
  source: Draft
  readonly edit?: TaskEdit
  readonly failed: boolean
  restored: boolean
  current: () => boolean
  save: (edit: TaskEdit) => Promise<boolean>
  created: () => void
}

export function taskEdit(d: TaskEdit & Pick<SavedDraft, 'evidence' | 'handoff'>): TaskEdit {
  return {
    worker: d.worker,
    reviewedOwner: d.reviewedOwner,
    content: d.content,
    planOnly: d.planOnly,
    requireCheck: d.requireCheck,
    deps: d.deps,
    codeDeps: d.codeDeps,
    decisionRefs: d.decisionRefs,
    turnCeiling: d.turnCeiling,
    completionUpdate: d.completionUpdate,
    delegate: d.delegate,
    policy: { mode: d.policy.mode, limit: d.policy.limit, selected: d.policy.selected },
    checkAfterDelegationFor: d.checkAfterDelegationFor,
    claudeHandoff: d.claudeHandoff,
    omittedReference: !!d.evidence || !!d.handoff?.source.task?.omittedReference,
  }
}

const text = (value: unknown) => typeof value === 'string'
const optional = (value: unknown) => value === undefined || text(value)
const strings = (value: unknown) => Array.isArray(value) && value.every(text)

export function readTaskEdit(d: TaskEdit): TaskEdit | undefined {
  if (!d) return
  const { content, policy, receipt, completionUpdate: update, reviewedOwner: owner } = d
  if (
    !text(d.worker) ||
    !d.worker ||
    !content ||
    ![content.title, content.context, content.expected, content.files].every(text) ||
    ![content.review, d.planOnly, d.requireCheck, d.delegate].every((v) => typeof v === 'boolean') ||
    ![d.claudeHandoff, d.omittedReference].every((v) => v === undefined || typeof v === 'boolean') ||
    !optional(d.turnCeiling) ||
    !optional(d.checkAfterDelegationFor) ||
    !strings(d.deps) ||
    !strings(d.codeDeps) ||
    !Array.isArray(d.decisionRefs) ||
    !d.decisionRefs.every((r) => text(r?.id) && Number.isSafeInteger(r.revision) && r.revision > 0) ||
    !policy ||
    !['project', 'off', 'existing', 'shortlist'].includes(policy.mode) ||
    !text(policy.limit) ||
    !Array.isArray(policy.selected) ||
    !policy.selected.every((w) => text(w?.id) && text(w.name) && optional(w.key)) ||
    (owner !== null && (!text(owner?.key) || !optional(owner?.version))) ||
    (receipt !== undefined &&
      (!text(receipt?.key) ||
        !receipt.key ||
        !text(receipt.signature) ||
        !/^[0-9a-f]{64}$/.test(receipt.signature))) ||
    (update !== undefined &&
      update?.mode !== 'off' &&
      (update?.mode !== 'once' ||
        ![update.from, update.to, update.note].every(text) ||
        !Array.isArray(update.endpoints) ||
        !update.endpoints.every(strings) ||
        typeof update.includeResult !== 'boolean' ||
        typeof update.defer !== 'boolean'))
  )
    return
  // Project only known form fields. A saved row cannot supply callbacks or an approval.
  return { ...taskEdit(d), receipt, omittedReference: d.omittedReference }
}

export function sourceMatches(p: Project, accounts: Account[], source: Draft) {
  const target = firstTarget(p, accounts)
  return (
    !!target.account &&
    target.account === source.target?.account &&
    target.branch === source.target.branch &&
    target.standalone === source.target.standalone &&
    matchesDefaults(p, source.expectedDefaults)
  )
}

export function availableOwner(worker: Worker, accounts: Account[]) {
  const { profile, provider } = turnAccount(worker, accounts)
  return (
    !worker.archived &&
    provider === 'codex' &&
    profile?.id === 'default' &&
    !profile.accountChanged &&
    !profile.loginReview &&
    !profile.defaultHomeChanged
  )
}

export function taskHold(
  first: TaskHandoff,
  p: Project,
  worker: Worker | undefined,
  accounts: Account[],
  snapshot?: Snapshot,
) {
  const key = first.edit?.receipt?.key
  if (key && p.tasks.some((t) => t.id === key))
    return 'This request already appears in Tasks. Check the saved task before continuing.'
  if (first.failed) return 'Could not save these edits. Keep Relay open and retry the save.'
  if (!first.current())
    return 'This draft changed in another window. Close this form and review the latest draft.'
  if (
    snapshot?.defaultHomeChanged ||
    snapshot?.loginReview ||
    snapshot?.accountChanged ||
    !sourceMatches(p, accounts, first.source) ||
    !worker ||
    !availableOwner(worker, accounts)
  )
    return 'Check the original checkout, project settings and Default Codex sign-in before assigning.'
  if (first.source.mode === 'pair') return 'Build and review needs a connected builder and reviewer.'
  if (first.source.mode === 'lead' && !worker.lead) return 'Choose the project lead to request a plan.'
}
