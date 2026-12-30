import { DesignSlot } from './design/WorkspaceDesign'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  ListChecks,
  MessagesSquare,
  Plus,
  UsersRound,
  UserRoundPlus,
  Workflow,
  SlidersHorizontal,
  GitPullRequest,
  X,
  Clock3,
} from 'lucide-react'
import { matchesDefaults, projectDefaults } from '../server/project-defaults.mjs'
import { builder, lead, reviewer } from '../server/first-roles.mjs'
import { roleModel } from '../server/turn-settings.mjs'
import type { Account, Action, Panel, Project } from './types'
import { uniqueById } from './records'
import { agentLabel } from './agentLabel'
import { pairPlan } from './pairPlan'
import { ruleAccountsMatch } from '../server/completion-address.mjs'
import type { FirstMode, useFirstAssignment } from './useFirstAssignment'
import { firstTarget, availableOwner, sourceMatches } from './firstAssignmentTask'
import { Avatar } from './Avatar'
import { onDemand } from './onDemand'
import type { Prefs } from './preferences'
import { starters } from './teams/presets.mjs'
import './first-assignment.css'

const ModeAdvice = onDemand(async () => ({ default: (await import('./ModeAdvice')).ModeAdvice }))
const trio = starters.find((template) => template.id === 'trio')
const modes = [
  ['solo', 'Codex'],
  ['pair', 'Build and review'],
  ['lead', 'Lead plans'],
] as const

type Props = {
  p: Project
  prefs: Prefs
  act: Action
  state: ReturnType<typeof useFirstAssignment>
  queue?: string
  account?: string
  add: () => void
  accounts?: Account[]
  customize: (text: string) => void
  assign?: (panel: Panel) => void
  discover?: () => void
  teams?: (preset?: string) => void
}

export function FirstAssignment({
  p,
  prefs,
  act,
  state,
  queue,
  account,
  add,
  discover,
  teams,
  customize,
  assign,
  accounts,
}: Props) {
  const { eligible, draft, update, submit, input, pending } = state
  const [open, setOpen] = useState<boolean>()
  const expanded = open ?? prefs.composerTools
  const tools = useId()
  const [copied, setCopied] = useState(false)
  const [showCriteria, setShowCriteria] = useState(false)
  const expectedInput = useRef<HTMLTextAreaElement>(null)
  const revealFromReview = useRef(false)
  useLayoutEffect(() => {
    // The new field precedes Review in tab order. A keyboard user would
    // otherwise skip straight to Start task, with Space still toggling Review.
    if (revealFromReview.current) expectedInput.current?.focus()
    revealFromReview.current = false
  })
  const [collapsed, collapse] = useState(false)
  const text = draft?.text ?? ''
  const expected = draft?.expected ?? ''
  const mode = draft?.mode
  const defaults = draft?.expectedDefaults ?? projectDefaults(p)
  const review = draft?.review ?? defaults.defaultReview
  const criteriaVisible = (!mode && review) || showCriteria || !!expected
  const { copies } = state
  const target = firstTarget(p, accounts ?? [])
  const original = draft?.target
  const moved =
    original &&
    (target.branch !== original.branch ||
      target.standalone !== original.standalone ||
      target.account !== original.account)
  const changed = !!draft && (moved || !matchesDefaults(p, draft.expectedDefaults))
  // An account hold or checkout switch can arrive while storage is saving the request.
  const destinationReady = useRef(false)
  useLayoutEffect(() => {
    destinationReady.current = !!target.account && eligible && !changed && !p.activityStale && !p.storageHold
    return () => {
      destinationReady.current = false
    }
  })
  const busy = state.launching || draft?.status === 'sending' || draft?.status === 'saved'
  const tooLong = mode === 'pair' && text.trim().length > 4000
  const disabled =
    busy ||
    changed ||
    copies?.stale ||
    copies?.failed ||
    !!draft?.task ||
    !target.account ||
    tooLong ||
    !text.trim() ||
    !!p.activityStale ||
    !!p.storageHold
  const queued = p.paused || queue
  const designRequest = !draft?.key && /^\/ui(?:\s|$)/i.test(text)
  const action = designRequest
    ? 'Customize Relay'
    : draft?.status === 'retry'
      ? 'Retry'
      : mode === 'lead'
        ? queued
          ? 'Queue plan'
          : 'Ask for plan'
        : (queued ? 'Queue ' : 'Start ') + (mode === 'pair' ? 'pair' : 'task')
  const status = state.launching
    ? 'Launching mission…'
    : draft?.status === 'saved'
      ? 'Task saved. Waiting for the workspace to refresh…'
      : draft?.status === 'sending'
        ? 'Sending assignment…'
        : draft?.error
  function edit(change: { text?: string; expected?: string; review?: boolean; mode?: FirstMode }) {
    if (draft?.key || pending || (draft?.task && !draft.task.receipt)) return
    setCopied(false)
    const next = { text, expected, review, mode, ...change }
    const override = next.review !== defaults.defaultReview
    update(
      next.text || next.expected || override || next.mode
        ? {
            text: next.text,
            expected: next.expected,
            mode: next.mode,
            expectedDefaults: defaults,
            target: original ?? target,
            review: override ? next.review : undefined,
          }
        : undefined,
      !!draft?.task?.receipt,
    )
  }
  function send() {
    if (disabled) return
    if (designRequest) {
      customize(text.slice(3).trim())
      edit({ text: '' })
    } else void submit(act, target, () => destinationReady.current)
  }
  function shortcut(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !eligible ||
      e.key !== 'Enter' ||
      !(e.metaKey || e.ctrlKey || (designRequest && !e.shiftKey)) ||
      e.nativeEvent.isComposing
    )
      return
    e.preventDefault()
    if (!e.repeat) send()
  }
  const field = (
    <textarea
      ref={input}
      aria-label="First assignment"
      value={text}
      placeholder="Message Codex…"
      rows={2}
      readOnly={!!draft?.key || !!pending || (!!draft?.task && !draft.task.receipt)}
      onChange={(e) => edit({ text: e.target.value })}
      onKeyDown={shortcut}
    />
  )
  const criteria = (
    <label className="first-criteria">
      <span>Expected result</span>
      <textarea
        autoFocus={showCriteria && (mode !== undefined || !review) && !expected}
        ref={expectedInput}
        className="first-expected"
        aria-label="Expected result"
        rows={2}
        value={expected}
        readOnly={!!draft?.key || !!pending || (!!draft?.task && !draft.task.receipt)}
        placeholder="Checks or deliverables…"
        onChange={(e) => {
          setShowCriteria(true)
          edit({ expected: e.target.value })
        }}
        onKeyDown={shortcut}
      />
    </label>
  )
  const task = draft?.task
  const savedTask = task && (
    <details>
      <summary>View task edits</summary>
      <textarea
        readOnly
        aria-label="Saved task edits"
        rows={5}
        value={[task.content.title, task.content.context, task.content.expected, task.content.files]
          .filter(Boolean)
          .join('\n\n')}
      />
    </details>
  )
  const discard = (
    <button className="link" type="button" onClick={() => update()}>
      Discard draft
    </button>
  )
  const recovery = copies && (
    <>
      {copies.failed ? (
        <div className="first-copy" role="alert">
          {draft
            ? 'This draft could not be saved on this device. Keep Relay open.'
            : 'Could not update saved drafts. Check device storage.'}
          <button className="link" type="button" disabled={busy} onClick={state.retrySave}>
            Retry save
          </button>
        </div>
      ) : copies.readFailed ? (
        <div className="first-copy" role="alert">
          Could not load saved drafts. Return to this window to try again.
        </div>
      ) : copies.stale ? (
        <div className="first-copy" role="alert">
          Another window changed or removed this draft.
          <button className="link" type="button" disabled={busy} onClick={state.retrySave}>
            Keep a separate copy
          </button>
        </div>
      ) : copies.restored && draft && !draft.key ? (
        <div className="first-copy">
          <span>
            Restored draft ·{' '}
            {mode === 'pair' ? builder.name + ' + ' + reviewer.name : mode === 'lead' ? lead.name : 'Codex'} ·{' '}
            {original?.account || 'Account unavailable'} · {original?.branch || 'Local project'}
          </span>
          {!busy && !pending && eligible && discard}
        </div>
      ) : null}
      {!draft?.key && !busy && !pending && copies.rows.some((row) => row.id !== copies.current) && (
        <label className="first-copy">
          Other drafts
          <select
            aria-label="Open another first assignment"
            value=""
            disabled={copies.failed || copies.saving}
            onChange={(e) => state.choose(e.target.value)}
          >
            <option value="" disabled>
              Choose a draft
            </option>
            {copies.rows
              .filter((row) => row.id !== copies.current)
              .map((row) => (
                <option key={row.id} value={row.id}>
                  {new Date(row.updated).toLocaleTimeString()} ·{' '}
                  {(row.draft.text || row.draft.expected || row.draft.mode || 'Review').slice(0, 90)}
                </option>
              ))}
          </select>
        </label>
      )}
    </>
  )
  if (!eligible && !text && !expected && !copies?.failed) return null
  const handoffReady = !!draft && sourceMatches(p, accounts ?? [], draft)
  const people =
    !eligible && handoffReady && !draft?.key && !p.activityStale && !p.storageHold
      ? uniqueById(p.workers).filter((worker) => availableOwner(worker, accounts ?? []))
      : []
  const owner = draft?.task
    ? people.find((worker) => worker.id === draft.task?.worker)
    : (people.find((worker) => worker.lead) ?? (mode === 'lead' ? undefined : people[0]))
  const offerTask =
    !busy &&
    !copies?.stale &&
    !copies?.failed &&
    !pending &&
    !!assign &&
    !!owner &&
    !!(text.trim() || expected.trim())
  const connected =
    offerTask &&
    mode !== 'lead' &&
    !draft?.task &&
    !state.attempted &&
    !!text.trim() &&
    text.trim().split('\n', 1)[0].length <= 4000
      ? uniqueById(p.completionRules ?? []).flatMap((rule) => {
          if (rule.paused || rule.titleContains !== undefined) return []
          const from = people.find((w) => w.id === rule.from)
          const to = people.find((w) => w.id === rule.to)
          if (!from || !to || !ruleAccountsMatch(rule, from, to)) return []
          const plan = pairPlan(p, from.id, to.id)
          return plan ? [{ plan, from, to }] : []
        })
      : []
  const pair = connected.length === 1 ? connected[0] : undefined
  const expandable = offerTask && !status && !copies?.failed
  if (!eligible)
    return (
      <div className="first-recovery" data-collapsed={expandable && collapsed}>
        {recovery}
        {expandable ? (
          <button
            type="button"
            className="first-toggle"
            aria-label={(collapsed ? 'Expand' : 'Collapse') + ' first draft'}
            title={collapsed ? 'Expand first draft' : 'Collapse first draft'}
            aria-expanded={!collapsed}
            onClick={() => collapse(!collapsed)}
          >
            <ChevronRight size={15} /> Unassigned draft
            {collapsed && <bdi>{text || expected}</bdi>}
          </button>
        ) : (
          <span role="status">
            {pending?.status === 'retry'
              ? 'Launch unconfirmed. Discarding this draft won’t cancel accepted work.'
              : draft?.status === 'retry'
                ? 'Delivery unconfirmed. Check Tasks before sending this draft elsewhere.'
                : status || 'Project changed. This draft hasn’t been assigned.'}
          </span>
        )}
        {field}
        {expected && criteria}
        {!offerTask && savedTask}
        {!draft?.key &&
          !pending &&
          (!handoffReady ? (
            <span role="status">
              Check the original checkout, settings and Default Codex account before assigning.
            </span>
          ) : draft?.task?.receipt ? (
            <span role="alert">Delivery unconfirmed. Check Tasks before retrying the same request.</span>
          ) : draft?.task && !copies?.failed && !copies?.stale ? (
            <span role="status">
              {!owner
                ? 'The original agent is unavailable.'
                : copies?.saving
                  ? 'Saving task edits…'
                  : 'Task edits saved. Reopen the task to review them.'}
            </span>
          ) : mode === 'pair' && !pair ? (
            <span role="status">
              Build and review needs a connected builder and reviewer. A single agent cannot run both stages.
            </span>
          ) : mode === 'lead' && !owner ? (
            <span role="status">Choose a project lead before requesting a read-only plan.</span>
          ) : null)}
        <div>
          {pending?.status === 'retry' && assign && (
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                const firstDraft = state.taskDraft()
                if (firstDraft) assign({ kind: 'missions', tab: 'plan', pairPlan: pending.pair, firstDraft })
              }}
            >
              Check launch
            </button>
          )}
          {offerTask && pair && (
            <button
              type="button"
              className="btn primary first-pair"
              onClick={() => {
                const firstDraft = state.taskDraft()
                if (firstDraft) assign({ ...pair.plan, firstDraft })
              }}
            >
              <span>Use draft · Build and review</span>
              <span>
                <bdi>{agentLabel(p.workers, pair.from)}</bdi> → <bdi>{agentLabel(p.workers, pair.to)}</bdi>
              </span>
            </button>
          )}
          {offerTask && (
            <button
              className={pair ? 'btn' : 'btn primary'}
              disabled={mode === 'pair'}
              type="button"
              onClick={() => {
                const next = state.taskDraft()
                if (next) assign({ kind: 'task', worker: owner.id, firstDraft: next })
              }}
            >
              {draft?.task && copies?.restored ? 'Review task draft' : 'Use in new task'}
              {copies?.restored && owner && (
                <>
                  {' '}
                  · <bdi>{agentLabel(p.workers, owner)}</bdi>
                </>
              )}
            </button>
          )}
          <button
            className="btn"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  [text, expected && 'Expected result: ' + expected].filter(Boolean).join('\n\n'),
                )
                setCopied(true)
              } catch {
                input.current?.select()
              }
            }}
          >
            <Copy size={14} />
            {copied ? 'Copied' : 'Copy'}
          </button>
          {task && !task.receipt && !busy && !copies?.stale && (
            <button className="link" type="button" onClick={() => update({ ...draft, task: undefined })}>
              Discard task edits
            </button>
          )}
          {!busy && discard}
        </div>
      </div>
    )
  const context = [
    mode === 'pair'
      ? builder.name + ' + ' + reviewer.name + ' · shared checkout'
      : mode === 'lead'
        ? lead.name + ' · plan only'
        : '',
    account && account + ' account',
    roleModel(p, { lead: mode === 'lead' }) || p.model,
    p.effortPolicy && p.effortPolicy !== 'off' ? 'Role effort policy' : p.effort,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <form
      className="empty-office first-assignment"
      data-position={prefs.composerPosition}
      aria-label="New thread"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && expanded && !e.nativeEvent.isComposing) {
          e.preventDefault()
          e.stopPropagation()
          setOpen(false)
          input.current?.focus()
        }
      }}
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <DesignSlot location="abovePrompt" />
      {recovery}
      {task && (
        <div className="first-copy">
          The task’s original agent is unavailable. Review your saved text before starting a new task.
          {savedTask}
          {!copies?.restored && discard}
        </div>
      )}
      <div className="first-composer">
        {field}
        {criteriaVisible && criteria}
        <div className="first-toolbar">
          <button
            type="button"
            title="More actions"
            aria-label="More actions"
            aria-expanded={expanded}
            aria-controls={expanded ? tools : undefined}
            onClick={() => setOpen(!expanded)}
          >
            {expanded ? <X size={17} /> : <Plus size={18} />}
          </button>
          <label className="first-mode">
            <Avatar
              size={23}
              model={roleModel(p, { lead: mode === 'lead' }) || p.model}
              effort={p.effortPolicy && p.effortPolicy !== 'off' ? undefined : p.effort}
            />
            {modes.find(([value]) => value === (mode ?? 'solo'))?.[1]}
            <ChevronDown size={13} />
            <select
              aria-label="Assignment mode"
              value={mode ?? 'solo'}
              disabled={!!draft?.key || changed}
              onChange={(e) =>
                edit({ mode: e.target.value === 'solo' ? undefined : (e.target.value as FirstMode) })
              }
            >
              {modes.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {!mode && (
            <label className="first-review" title="Review result in Inbox before completion">
              <input
                type="checkbox"
                aria-label="Review result"
                checked={review}
                disabled={!!draft?.key || changed}
                onChange={(e) => {
                  const checkbox = e.currentTarget
                  revealFromReview.current =
                    checkbox.checked && !criteriaVisible && checkbox.matches(':focus-visible')
                  edit({ review: checkbox.checked })
                }}
              />
              <GitPullRequest size={15} />
              <span>Review</span>
            </label>
          )}
          {!criteriaVisible && !draft?.key && (
            <button
              type="button"
              title="Add expected result"
              aria-label="Add expected result"
              onClick={() => setShowCriteria(true)}
            >
              <ListChecks size={17} />
            </button>
          )}
          <button
            className="first-send"
            aria-label={action}
            disabled={disabled}
            title={action + ' (⌘/Ctrl + Enter)'}
          >
            {designRequest ? (
              <SlidersHorizontal size={15} />
            ) : draft?.status === 'retry' ? (
              'Retry'
            ) : queued ? (
              <>
                <Clock3 size={15} />
                <span>Queue</span>
              </>
            ) : null}
            <ArrowUp size={18} />
          </button>
        </div>
        {context && <div className="first-context">{context}</div>}
      </div>
      {tooLong && <p role="alert">Shorten the goal to 4,000 characters for Build and review.</p>}
      {!target.account && !busy ? (
        <p role="status">
          Check the Default Codex account in Connection settings before assigning this work.{' '}
          {draft?.key && discard}
        </p>
      ) : changed && !busy ? (
        <p role="status">
          {moved
            ? 'The assignment would now go to ' +
              target.account +
              ' · ' +
              (target.branch || 'Local project') +
              '.'
            : 'Project defaults changed.'}{' '}
          {!mode && (p.defaultReview ? 'Review will be on.' : 'Review will be off.')}{' '}
          {draft.key || draft.task ? (
            <>Check Tasks before trying a new assignment. {discard}</>
          ) : (
            <button
              className="link"
              type="button"
              onClick={() =>
                update({
                  text,
                  expected,
                  mode,
                  target,
                  expectedDefaults: projectDefaults(p),
                  ...(mode && { review: draft.review }),
                })
              }
            >
              Use current settings
            </button>
          )}
        </p>
      ) : (
        status && (
          <p role="status">
            {status} {draft?.status === 'retry' && discard}
          </p>
        )
      )}
      {expanded && (
        <div id={tools} className="first-options" role="group" aria-label="Composer actions">
          <button type="button" onClick={add} disabled={busy}>
            <UserRoundPlus size={15} />
            Add agent
          </button>
          {discover && (
            <button type="button" onClick={discover} disabled={busy}>
              <MessagesSquare size={15} />
              Find Codex threads
            </button>
          )}
          {teams && (
            <button type="button" onClick={() => teams()} disabled={busy}>
              <UsersRound size={15} />
              Team templates
            </button>
          )}
          {teams && trio && (
            <button
              type="button"
              aria-label={'Preview ' + trio.name}
              onClick={() => teams(trio.id)}
              disabled={busy}
            >
              <GitPullRequest size={15} />
              {trio.name}
            </button>
          )}
          {assign && (
            <>
              <button
                type="button"
                onClick={() => assign({ kind: 'missions', tab: 'builder' })}
                disabled={busy}
              >
                <Workflow size={15} />
                Visual workflow builder
              </button>
              <button
                type="button"
                onClick={() => assign({ kind: 'settings', tab: 'workspace' })}
                disabled={busy}
              >
                <SlidersHorizontal size={15} />
                Customize Relay
              </button>
            </>
          )}
          {text.trim() && !draft?.key && !changed && <ModeAdvice p={p} text={text} mode={mode} />}
        </div>
      )}
    </form>
  )
}
