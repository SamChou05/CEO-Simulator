import { useLayoutEffect, useRef, useState } from 'react'
import { resolveTurnPlan, roleModel } from '../../server/turn-settings.mjs'
import { unique, uniqueById } from '../records'
import { workerPayload } from '../teams/create.mjs'
import { emptyRole, roleAccount, validateMembers, type DraftRole } from '../teams/presets.mjs'
import { TeamAccount } from '../teams/TeamAccount'
import type { DetailProps, MissionProposal, Worker } from '../types'
import { useIntentKey } from '../useIntentKey'
import type { Step } from './plan'
import { resolveProposal } from './proposal'
import './SpecialistReview.css'

type Props = Pick<DetailProps, 'p' | 'snapshot' | 'act'> & {
  original: MissionProposal
  draftStage?: Step
  taskId: string
  disabled: boolean
  onSelect: (workerId: string) => void
}
type Suggestion = NonNullable<MissionProposal['specialist']>

function creationFailure(error: unknown) {
  const message = error instanceof Error ? error.message : ''
  if (message === 'Review the updated draft before adding an agent.')
    return 'The draft changed. Review the latest plan before adding an agent.'
  if ((error as { rejected?: boolean } | null)?.rejected !== true)
    return 'Creation wasn’t confirmed. Check the team or retry the same request.'
  // Server errors can include checkout paths. Only translate known rejections.
  switch (message) {
    case 'The proposed specialist or planning review changed. Reopen the proposal.':
      return 'The proposal or its original stage owners changed. Check the team and reopen the proposal.'
    case 'A specialist already exists for this proposal. Review the existing agent before continuing.':
    case 'Another tab is preparing a specialist for this proposal. Review that agent first.':
      return 'Another request already claimed this specialist. Check the team for the created agent.'
    case 'A worker with this name already exists':
      return 'This name is taken. Choose another name or select an existing agent.'
    default:
      return 'Specialist creation was rejected. Check the proposal, account and checkout settings.'
  }
}

export function SpecialistReview(props: Props) {
  const { p, taskId, original } = props
  const suggestion = original.specialist
  if (!suggestion || p.demo) return null
  const source = resolveProposal(p, { task: taskId, id: original.id })
  const step = unique(original.steps, suggestion.stage)
  if (
    !step ||
    (props.draftStage && props.draftStage.id !== step.id) ||
    ![suggestion.name, suggestion.role, suggestion.instructions, suggestion.reason].every(
      (field) => typeof field === 'string',
    ) ||
    source.kind !== 'review' ||
    source.original.worker !== original.worker ||
    source.original.attempt !== original.attempt ||
    JSON.stringify(source.original.specialist) !== JSON.stringify(suggestion) ||
    JSON.stringify(unique(source.original.steps, suggestion.stage)) !== JSON.stringify(step)
  )
    return (
      <p className="ms-specialist ms-danger" role="alert">
        This suggestion changed. Reopen the current proposal.
      </p>
    )
  return (
    <Review
      {...props}
      key={JSON.stringify([p.id, taskId, original.id, original.attempt, suggestion, step])}
      suggestion={suggestion}
      step={props.draftStage ?? step}
    />
  )
}

function Review({
  p,
  taskId,
  original,
  suggestion,
  step,
  snapshot,
  disabled,
  act,
  onSelect,
}: Props & { suggestion: Suggestion; step: Step }) {
  const [mode, show] = useState<'summary' | 'new' | 'existing' | 'skipped' | 'selected'>('summary')
  const [member, setMember] = useState<DraftRole>(() => ({
    ...emptyRole(p.workers.length % 6),
    name: suggestion.name,
    role: suggestion.role,
    instructions: suggestion.instructions,
    accountId: 'default',
  }))
  const [receiveDelegation, allowDelegation] = useState(false)
  const [choice, choose] = useState('')
  const [error, fail] = useState('')
  const [busy, setBusy] = useState(false)
  const [receipt, confirm] = useState('')
  const pending = useRef(false)
  const intent = useIntentKey()
  const specialistFor = { task: taskId, proposal: original.id, stage: step.id }
  const matches = p.workers.filter(
    ({ specialistFor: ref }) => ref?.task === taskId && ref.proposal === original.id && ref.stage === step.id,
  )
  const active = uniqueById(p.workers).filter((w) => !w.archived)
  const recovered =
    matches.length === 1 && (!receipt || matches[0].id === receipt)
      ? unique(active, matches[0].id)
      : undefined
  const blocked = disabled || !!p.activityStale || !!p.storageHold
  const missingOwner = original.steps.some((s) => !unique(active, s.worker))
  const issue =
    (missingOwner && 'An original stage owner is unavailable. Restore the agent or request a new plan.') ||
    validateMembers([member], p, snapshot)[0] ||
    (p.effortPolicy &&
    p.effortPolicy !== 'off' &&
    member.effort &&
    !['medium', 'high'].includes(member.effort)
      ? 'Choose Medium, High or the role default.'
      : '')
  const expanded = mode === 'new' || mode === 'existing'
  const locked = blocked || busy
  const heading = useRef<HTMLButtonElement>(null)
  function close(next: 'skipped' | 'selected' | 'summary') {
    show(next)
    heading.current?.focus()
  }
  function select(id: string) {
    if (locked || !id) return
    close('selected')
    onSelect(id)
  }

  // The callback captured at the click carries the editor's draft revision
  // check. Validate the receipt against the latest roster, never a newer draft.
  const received = useRef<Props['onSelect'] | null>(null)
  useLayoutEffect(() => {
    if (!receipt || !received.current || busy) return
    const apply = received.current
    received.current = null
    if (blocked) return
    if (matches.length || p.workers.some((w) => w.id === receipt)) {
      if (!recovered) return
    }
    // Keep the linked agent available if the editor declines a stale choice.
    apply(receipt)
  })
  async function create() {
    if (locked || pending.current || matches.length || receipt || issue) return
    // The specialist endpoint pins the project default and rejects module overrides.
    const { modules: _modules, ...fields } = workerPayload({ ...member, lead: false }, p)
    const payload = { ...fields, receiveDelegation, specialistFor }
    pending.current = true
    setBusy(true)
    fail('')
    try {
      const id = await act('worker', { ...payload, key: intent.keyFor(payload) })
      if (typeof id !== 'string' || !id || id.trim() !== id) throw new Error()
      received.current = onSelect
      confirm(id)
    } catch (error) {
      fail(creationFailure(error))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <section className="ms-specialist" aria-label="Suggested specialist">
      <div className="ms-row ms-wrap">
        <div className="ms-fill ms-truncate">
          <strong>
            {mode === 'skipped'
              ? 'Suggestion skipped'
              : mode === 'selected'
                ? 'Selection sent to draft'
                : recovered
                  ? 'Specialist created'
                  : 'Optional specialist'}
          </strong>
          {mode !== 'selected' && (
            <>
              {' '}
              · <bdi>{recovered?.name ?? suggestion.name}</bdi>
            </>
          )}
          {' · '}
          {step.title || 'Untitled stage'}
        </div>
        <button
          ref={heading}
          className="ms-link"
          type="button"
          aria-expanded={expanded}
          disabled={busy}
          onClick={() => show(expanded ? 'summary' : 'new')}
        >
          {expanded ? 'Close review' : 'Review specialist'}
        </button>
        {mode !== 'skipped' && mode !== 'selected' && (
          <button type="button" className="ms-link" disabled={busy} onClick={() => close('skipped')}>
            Skip
          </button>
        )}
      </div>
      {expanded && (
        <div className="ms-specialist-body">
          <p>{suggestion.reason}</p>
          <dl>
            <dt>Draft task</dt>
            <dd>
              {step.title || 'Untitled stage'}
              {step.context && '\n' + step.context}
            </dd>
            <dt>Files</dt>
            <dd>{step.files || 'Unspecified'}</dd>
            <dt>Expected result</dt>
            <dd>{step.expected || 'Unspecified'}</dd>
          </dl>
          <div className="ms-row ms-wrap">
            <button
              type="button"
              className="btn"
              disabled={busy}
              aria-pressed={mode === 'new'}
              onClick={() => show('new')}
            >
              {matches.length || receipt ? 'Created agent' : 'New specialist'}
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              aria-pressed={mode === 'existing'}
              onClick={() => show('existing')}
            >
              Choose existing
            </button>
          </div>
          {(p.activityStale || p.storageHold) && (
            <p role="status" className="ms-warning">
              Wait for a current, writable project before selecting an agent.
            </p>
          )}
          {mode === 'existing' ? (
            <div className="ms-row ms-wrap">
              <label className="ms-field ms-fill">
                Existing agent
                <select disabled={locked} value={choice} onChange={(e) => choose(e.target.value)}>
                  <option value="">Select an agent</option>
                  {choice && !active.some((w) => w.id === choice) && (
                    <option value={choice} disabled>
                      Agent unavailable
                    </option>
                  )}
                  {active.map((w) => (
                    <option key={w.id} value={w.id}>
                      {agentLabel(w, snapshot)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                className="btn"
                type="button"
                disabled={locked || !active.some((w) => w.id === choice)}
                onClick={() => select(choice)}
              >
                Use in draft
              </button>
            </div>
          ) : matches.length || receipt ? (
            recovered ? (
              <div className="ms-row ms-wrap">
                <span className="ms-fill">Already created · {agentLabel(recovered, snapshot)}</span>
                <button type="button" className="btn" disabled={locked} onClick={() => select(recovered.id)}>
                  Use in draft
                </button>
              </div>
            ) : (
              <p role="status">
                Check the team. The created specialist cannot be identified as one active agent yet.
              </p>
            )
          ) : (
            <>
              <NewAgent p={p} snapshot={snapshot} member={member} setMember={setMember} busy={locked} />
              <label className="ms-row ms-check">
                <input
                  type="checkbox"
                  disabled={locked}
                  checked={receiveDelegation}
                  onChange={(event) => allowDelegation(event.target.checked)}
                />
                Also accept automatic assignments from the lead
              </label>
              {issue && (
                <p role="status" className="ms-warning">
                  {issue}
                </p>
              )}
              {error && !issue && (
                <p role="alert" className="ms-danger">
                  {error}
                </p>
              )}
              <div className="ms-row ms-wrap">
                <span className="ms-muted ms-fill">
                  Adds a non-lead agent to the team now. This stage waits for launch.
                </span>
                <button className="btn primary" type="button" disabled={locked || !!issue} onClick={create}>
                  {busy ? 'Creating…' : 'Create and select'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  )
}

function agentLabel(w: Worker, snapshot: Props['snapshot']) {
  const id = w.accountId ?? 'default'
  const name = unique(snapshot?.accounts ?? [], id)?.name || (id === 'default' ? 'Default' : id)
  return [w.name, w.role, name, w.id].join(' · ')
}

function NewAgent({
  p,
  snapshot,
  member,
  setMember,
  busy,
}: Pick<Props, 'p' | 'snapshot'> & { member: DraftRole; setMember: (m: DraftRole) => void; busy: boolean }) {
  const patch = (fields: Partial<DraftRole>) => setMember({ ...member, ...fields })
  const account = roleAccount(member, p, snapshot)
  const models = uniqueById(account?.models ?? [])
  const catalog = account?.id === 'default' ? account : snapshot
  const inherited = resolveTurnPlan(p, { accountId: member.accountId }, catalog)
  const { settings, hold } = resolveTurnPlan(p, member, catalog)
  const managed = p.effortPolicy && p.effortPolicy !== 'off'
  const efforts = (unique(models, settings.model)?.efforts ?? []).filter(
    (level) => !managed || level === 'medium' || level === 'high',
  )
  const label = roleModel(p, member)
    ? 'Role default'
    : p.model && p.model === inherited.settings.model
      ? 'Project default'
      : 'Account default'
  return (
    <fieldset className="ms-specialist-fields" disabled={busy}>
      <label className="ms-field">
        Agent name
        <input value={member.name} onChange={(e) => patch({ name: e.target.value })} />
      </label>
      <label className="ms-field">
        Role or purpose
        <input value={member.role} onChange={(e) => patch({ role: e.target.value })} />
      </label>
      <label className="ms-field ms-specialist-wide">
        Custom instructions
        <textarea
          rows={3}
          value={member.instructions}
          onChange={(e) => patch({ instructions: e.target.value })}
        />
      </label>
      <TeamAccount
        p={p}
        snapshot={snapshot}
        member={member}
        choose={(m) => patch({ accountId: m.accountId ?? 'default', model: '', effort: '' })}
      />
      {!p.noRepository && (
        <label className="ms-field">
          Checkout
          <select
            aria-label="Checkout"
            value={member.isolated === null ? '' : member.isolated ? 'isolated' : 'shared'}
            onChange={(e) => patch({ isolated: e.target.value ? e.target.value === 'isolated' : null })}
          >
            <option value="">Project default · {p.isolated ? 'New worktree' : 'Shared checkout'}</option>
            <option value="shared">Shared checkout</option>
            <option value="isolated">New isolated Git worktree</option>
          </select>
        </label>
      )}
      <label className="ms-field">
        Model
        <select
          aria-label="Model"
          value={member.model}
          onChange={(e) => patch({ model: e.target.value, effort: '' })}
        >
          <option value="">
            {label}
            {inherited.settings.model && ' · ' + inherited.settings.model}
          </option>
          {member.model && !unique(models, member.model) && (
            <option value={member.model}>{member.model} · unavailable</option>
          )}
          {models.map((m) => (
            <option value={m.id} key={m.id}>
              {m.name || m.id}
            </option>
          ))}
        </select>
      </label>
      <label className="ms-field">
        Reasoning effort
        <select
          aria-label="Reasoning effort"
          value={member.effort}
          onChange={(e) => patch({ effort: e.target.value })}
        >
          <option value="">Default</option>
          {member.effort && !efforts.includes(member.effort) && (
            <option value={member.effort}>{member.effort} · unavailable</option>
          )}
          {efforts.map((level) => (
            <option key={level}>{level}</option>
          ))}
        </select>
      </label>
      <span className="ms-specialist-wide ms-muted">
        Next turn · {account?.name || 'Account unavailable'} · {settings.model || 'Model unknown'} ·{' '}
        {settings.effort || (hold ? 'Unknown' : 'Default')} reasoning
        {managed && ' · Role effort policy'}
        {hold && <span className="ms-warning"> · On hold. {hold}</span>}
      </span>
    </fieldset>
  )
}
