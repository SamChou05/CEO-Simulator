import { useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Network } from 'lucide-react'
import { manualLead } from '../../server/manual-delegation.mjs'
import { shortlistAvailable } from '../../server/delegation-target.mjs'
import { decisionBlocks } from '../../server/decision-gates.mjs'
import { LeadDecisions } from '../decision-gates'
import { live } from '../model'
import type { Project, Task, Worker, Delegation, DecisionRef } from '../types'
import type { useTaskDraft } from '../useTaskDraft'
import { DelegationNotice } from './AgentRows'
import { DelegateShortlist, savedDelegates, ShortlistReceipt, shortlistState } from './DelegateShortlist'
import { usePanel } from './context'

type Form = ReturnType<typeof useTaskDraft>
const direction =
  'Break this goal into independently verifiable tasks. Delegate with relay_delegate, then review the results and report what remains.'

const hasDirection = (text: string) => text.split(/\r?\n/).includes(direction)

export function delegationContext(text: string, ask: boolean) {
  if (!ask || hasDirection(text)) return text
  return text ? text + '\n' + direction : direction
}

// Older tasks stored this request as plain text. Even an exact match may be
// authored, so removal always requires a choice on the current copy.
export function useCopiedDirection(form: Form, copy: boolean, assigned?: Worker) {
  const { content, worker, policy, planOnly } = form
  const [inherited] = useState(() => copy && hasDirection(content.context))
  const [kept, setKept] = useState(false)
  const contextRef = useRef<HTMLTextAreaElement>(null)
  const reason = planOnly
    ? 'Plans can’t delegate.'
    : policy.mode === 'off'
      ? 'Delegation is off.'
      : !assigned?.lead
        ? 'Only leads can delegate.'
        : ''
  useLayoutEffect(() => setKept(false), [content.context, worker, reason])

  const lines = inherited && reason && !kept ? content.context.split(/\r?\n/) : []
  const remaining = lines.filter((line) => line !== direction)
  const matches = lines.length - remaining.length
  function choose(keep: boolean) {
    if (keep) setKept(true)
    else form.setContent({ ...content, context: remaining.join('\n') })
    contextRef.current?.focus()
  }

  const blocked = matches > 0
  const notice = blocked && (
    <div className="rd-box rd-callout">
      <span role="alert">{reason} Keep this copied text?</span>
      <span className="rd-muted">{direction}</span>
      <div className="rd-inline rd-wrap">
        <button type="button" className="rd-btn rd-mini" onClick={() => choose(false)}>
          {matches === 1 ? 'Remove request' : 'Remove ' + matches + ' copies'}
        </button>
        <button type="button" className="rd-btn rd-mini" onClick={() => choose(true)}>
          Keep as text
        </button>
      </div>
    </div>
  )
  return { blocked, notice, contextRef }
}

const titles = {
  project: 'Project rules',
  existing: 'Existing agents only',
  shortlist: 'Selected agents only',
  off: 'Off',
}
const describe = ({ mode, limit }: Form['policy']) =>
  titles[mode] + (limit && mode !== 'off' ? ' · up to ' + limit : '')

export function policyDraft(p: Project, t?: Task, copyId?: string): Form['policy'] {
  const scope = t?.delegation
  return {
    mode: scope?.mode ?? 'project',
    limit: String(scope?.limit ?? ''),
    selected: savedDelegates(p, t),
    copy: copyId
      ? { id: copyId, version: t?.assignmentVersion, shortlist: scope?.mode === 'shortlist' }
      : undefined,
  }
}

function teamCapacity(p: Project, lead: Worker) {
  const active = p.workers.filter((w) => !w.archived)
  return {
    available: active.filter((w) => shortlistAvailable(p, lead.id, w)).length,
    slots: Math.max(0, (p.workerLimit ?? 0) - active.length),
  }
}

function TeamSetup({ existingOnly = false, requested = false }) {
  const { open, busy } = usePanel()
  // Use the creation callback to return to the original draft. The new
  // teammate joins the roster without taking over the lead's assignment.
  const add = () => open({ kind: 'worker', onWorkerCreated: () => {} })
  return (
    <>
      <span className="rd-muted" role="status">
        {existingOnly
          ? 'No eligible existing agents. Add a teammate or change the delegation rules.'
          : 'To delegate, add a teammate or raise the team size limit.'}{' '}
        {requested ? 'Clear the delegation request to continue solo.' : 'The lead can work solo.'}
      </span>
      <div className="rd-inline rd-wrap">
        <button type="button" className="rd-btn rd-mini" onClick={add} disabled={busy}>
          Add teammate
        </button>
        {!existingOnly && (
          <button
            type="button"
            className="rd-link"
            onClick={() => open({ kind: 'settings' })}
            disabled={busy}
          >
            Agent limits <ChevronRight size={13} />
          </button>
        )}
      </div>
    </>
  )
}

export function LeadChatHint({ worker }: { worker: Worker }) {
  const { p } = usePanel()
  if (!worker.lead || p.demo) return null
  const { available, slots } = teamCapacity(p, worker)
  if (!available && !slots) return <TeamSetup />
  return (
    <p className="rd-muted">
      {available} eligible {available === 1 ? 'teammate' : 'teammates'} · {slots} new agent{' '}
      {slots === 1 ? 'slot' : 'slots'}. Ask {worker.name} to delegate in chat or choose New task to set
      limits.
    </p>
  )
}

export function leadPolicy(p: Project, assigned: Worker | undefined, form: Form, task?: Task, child = false) {
  const saved = policyDraft(p, task)
  const { mode, limit, selected, copy } = form.policy
  const recipients = selected.map((pin) => pin.id)
  const changed =
    mode !== saved.mode ||
    limit !== saved.limit ||
    (mode === 'shortlist' &&
      (selected.length !== saved.selected.length ||
        selected.some((pin, index) => pin.id !== saved.selected[index].id)))
  const enabled = !p.demo && !form.planOnly && !child
  const editable = enabled && !!assigned?.lead
  const conflict = enabled && !editable && changed
  const original = copy && p.tasks.find((t) => t.id === copy.id)
  const staleCopy =
    enabled &&
    copy &&
    (copy.shortlist || original?.delegation?.mode === 'shortlist') &&
    (!original || original.assignmentVersion !== copy.version)
  const invalid = editable && limit !== '' && !/^([1-9]|[1-4][0-9]|50)$/.test(limit)
  const shortlist = editable && mode === 'shortlist' ? shortlistState(p, form.worker, selected) : undefined
  const { available, slots: room } =
    editable && assigned ? teamCapacity(p, assigned) : { available: 0, slots: 0 }
  const slots = mode === 'project' ? room : 0
  const canAsk = editable && mode !== 'off' && (shortlist ? !shortlist.error : available > 0 || slots > 0)
  return {
    saved,
    editable,
    staleCopy,
    shortlist,
    invalid,
    canAsk,
    slots,
    available,
    blocked:
      invalid || conflict || !!staleCopy || !!shortlist?.error || (enabled && form.delegate && !canAsk),
    fields:
      editable && (changed || shortlist)
        ? {
            delegation: { mode, ...(limit && { limit: Number(limit) }), ...(shortlist && { recipients }) },
            ...(shortlist && { expectedDelegates: selected.map((pin) => pin.key) }),
          }
        : {},
  }
}

// Keep the choice with this unsent assignment, outside reusable template content.
export function useDelegationCheck(form: Form, policy: ReturnType<typeof leadPolicy>, creating: boolean) {
  const { p, panel } = usePanel()
  const { checkAfterDelegationFor } = form.draft
  const eligible =
    creating &&
    policy.editable &&
    !policy.staleCopy &&
    form.policy.mode !== 'off' &&
    panel.evidenceKind !== 'check'
  const scope = eligible ? JSON.stringify([p.id, form.worker]) : undefined
  const checked = !!scope && checkAfterDelegationFor === scope
  function change(value: boolean) {
    form.update({ checkAfterDelegationFor: value ? scope : undefined })
  }
  useLayoutEffect(() => {
    if (checkAfterDelegationFor && !checked) change(false)
  }, [checkAfterDelegationFor, checked])
  // A temporary loss of teammates shouldn't silently drop a requested safeguard.
  return checked || (eligible && policy.canAsk) ? { checked, change } : undefined
}

// Sibling work can change assignmentVersion without changing this review.
// Keep the draft tied to the original lead, attempt and exact requirements.
export function useManualDelegation(form: Form, parent: Task | undefined, delegating: boolean) {
  const { p, panel } = usePanel()
  const lead = delegating && manualLead(p, parent)
  const scope =
    delegating &&
    JSON.stringify([
      parent?.id,
      parent?.worker,
      panel.expectedParentAttempt,
      parent?.decisionRefs?.map(({ id, revision }) => [id, revision]) ?? [],
    ])
  const [original] = useState(scope)
  const staleParent =
    delegating && (!lead || lead.run?.key !== panel.expectedParentAttempt || original !== scope)
  const stalePin = delegating && decisionBlocks(p, { decisionRefs: form.decisionRefs }).length > 0
  return {
    staleParent,
    blocked: staleParent || stalePin,
    preview: lead && parent && !staleParent && (
      <>
        <LeadDecisions
          p={p}
          parent={parent}
          selected={form.decisionRefs}
          onChange={(decisionRefs) => form.update({ decisionRefs })}
        />
        {stalePin && (
          <span className="rd-warn" role="alert">
            Remove outdated selections in Require decisions before delegating.
          </span>
        )}
      </>
    ),
  }
}

function usage(p: Project, task: Task) {
  const children = p.tasks.filter((t) => t.parent === task.id && t.delegatedByLead !== false)
  const legacy = children.some((t) => t.delegatedByLead === undefined)
  return (
    children.length +
    (task.subagents?.length ?? 0) +
    ' used' +
    (legacy ? ' including older subtasks with unknown origin' : '')
  )
}

export function PolicyReceipt({ p, task, selected }: { p: Project; task: Task; selected?: DecisionRef[] }) {
  if (task.parent && live(task)) {
    const parent = p.tasks.find((t) => t.id === task.parent)
    if (parent && live(parent))
      return <LeadDecisions p={p} parent={parent} selected={selected ?? task.decisionRefs ?? []} />
  }
  if (!task.delegation) return null
  const policy = policyDraft(p, task)
  return (
    <div className="rd-inline rd-wrap">
      <Network size={15} />
      <span className="rd-muted">
        Automatic delegation · {describe(policy)}
        {task.delegation.limit && ' · ' + usage(p, task)}
      </span>
      {policy.mode === 'shortlist' && <ShortlistReceipt selected={policy.selected} />}
    </div>
  )
}

export function LeadPolicy({
  form,
  task,
  assigned,
  policy,
  check,
}: {
  form: Form
  task?: Task
  assigned?: Worker
  policy: ReturnType<typeof leadPolicy>
  check: ReturnType<typeof useDelegationCheck>
}) {
  const { p, open } = usePanel()
  const help = useId()
  const { mode, limit, selected } = form.policy
  const { slots, canAsk, invalid, available, shortlist } = policy
  const needsTeam = !task && !canAsk && mode !== 'off' && !shortlist
  const reset = () => form.update({ policy: { ...policy.saved, copy: form.policy.copy }, delegate: false })
  if (policy.staleCopy)
    return (
      <span role="alert" className="rd-warn">
        The original assignment changed. Reopen Reuse task to review the latest delegation rules.
      </span>
    )
  if (!policy.editable || !assigned) {
    if (policy.blocked)
      return (
        <div className="rd-box rd-stack rd-tight" role="alert">
          Only the project lead can use these delegation changes. Choose the lead or discard the changes.
          <button type="button" className="rd-link" onClick={reset}>
            {!task && mode === 'shortlist'
              ? 'Remove shortlist and use project rules'
              : 'Discard delegation changes'}
          </button>
        </div>
      )
    return task ? <PolicyReceipt p={p} task={task} selected={form.decisionRefs} /> : null
  }
  function change(mode: Delegation['mode']) {
    form.update({
      policy: { ...form.policy, mode, limit: mode === 'off' ? '' : limit },
      delegate: form.delegate && mode !== 'off' && (mode !== 'existing' || !!available),
    })
  }
  return (
    <div className="rd-stack rd-tight">
      {!task && mode !== 'off' && (
        <label className="rd-check">
          <input
            type="checkbox"
            name="delegate"
            checked={form.delegate}
            disabled={!canAsk && !form.delegate}
            onChange={(e) => form.update({ delegate: e.target.checked })}
          />
          <span>Ask {assigned.name} to plan and delegate this work</span>
        </label>
      )}
      <details className="rd-deps">
        <summary>
          <Network size={15} />
          <span className="rd-fill">
            Automatic delegation · {invalid ? 'Check limit' : describe(form.policy)}
            {check?.checked && ' · Check before review'}
            {shortlist && selected.length > 0 && (
              <span className="rd-muted rd-ellipsis">{selected.map((pin) => pin.name).join(', ')}</span>
            )}
          </span>
          <ChevronRight size={14} />
        </summary>
        <div className="rd-stack rd-tight">
          <label className="rd-field">
            Delegation rules
            <select value={mode} onChange={(e) => change(e.target.value as Delegation['mode'])}>
              {(['project', 'existing', 'shortlist', 'off'] as const).map((m) => (
                <option key={m} value={m}>
                  {titles[m]}
                </option>
              ))}
            </select>
          </label>
          {shortlist && <DelegateShortlist p={p} form={form} state={shortlist} />}
          {mode !== 'off' && (
            <>
              <label className="rd-field">
                Subtask limit
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="No assignment cap"
                  value={limit}
                  aria-invalid={invalid}
                  onChange={(e) => form.update({ policy: { ...form.policy, mode, limit: e.target.value } })}
                />
              </label>
              {limit && task && <span className="rd-muted">{usage(p, task)}.</span>}
              <span className="rd-muted">
                The limit counts automatic subtasks across retries, including failed and cancelled work.
              </span>
              {check && (
                <>
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      name="checkAfterDelegation"
                      checked={check.checked}
                      aria-describedby={help}
                      onChange={(e) => check.change(e.target.checked)}
                    />
                    <span>Require a check before reviewing delegated work</span>
                  </label>
                  <span className="rd-muted" id={help}>
                    If the lead delegates, a check must pass before they review the results. No command runs
                    automatically. A check before starting is separate.
                  </span>
                </>
              )}
              {!shortlist && !needsTeam && (
                <div className="rd-inline rd-wrap">
                  <span className="rd-fill rd-muted">
                    {available} eligible now{mode === 'project' && ' · ' + slots + ' new agent slots'}
                  </span>
                  <button className="rd-link" type="button" onClick={() => open({ kind: 'settings' })}>
                    Agent limits <ChevronRight size={13} />
                  </button>
                </div>
              )}
            </>
          )}
          <span className="rd-muted">
            {mode === 'off'
              ? 'The lead cannot assign subtasks through Relay.'
              : 'The lead may delegate even without an explicit request.'}{' '}
            You can still delegate manually. Messages stay available.
          </span>
          {assigned.codex && !assigned.managedDelegation && <DelegationNotice />}
        </div>
      </details>
      {invalid && (
        <span role="alert" className="rd-warn">
          Enter a whole number from 1 to 50 or clear the subtask limit.
        </span>
      )}
      {shortlist?.error && (
        <span role="alert" className="rd-warn">
          {shortlist.error}
        </span>
      )}
      {needsTeam && <TeamSetup existingOnly={mode === 'existing'} requested={form.delegate} />}
    </div>
  )
}
