import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { CalendarClock, History, Play, Repeat2, X } from 'lucide-react'
import { deskRequest } from '../desks/data'
import { useDesignAccount } from '../design/DesignAccount'
import { protectWork } from '../protectWork'
import { displayId } from '../records'
import { inputLimit, validText, type Version } from '../routines/workbench/model'
import type { ChatConnection } from '../routines/ChatConnection'
import type { Account, Snapshot } from '../types'
import { accountProblem } from '../work/loginChange.mjs'
import type { Action, Job, Plan, ReportDecision, Run, State } from './model'
import { holdBackup, retireBackup } from '../backupLock'
import SavedExample from './SavedExample'
import './automations.css'

type Props = {
  space: string
  version: Version
  accounts?: Account[]
  connection?: ChatConnection
  close: () => void
  useDraft: (job: Job, run: Run) => void
  historyNote?: (job: Job, run: Run) => string | undefined
}
type Form = Plan & { includePreference: boolean; due: string }
type Exit = { job: Job; run: Run } | 'close'
type Command = 'pause' | 'disable' | 'cancel' | 'retry' | 'resume'
type Submit = (action: Action, success?: () => void) => Promise<void>
type ReportAction = Extract<Action, { action: 'review-report' }>
type Approval = { key: string; id: string }
type SupplyDraft = { generation: number; inputs: string[] }
type CorrectionDraft = { title: string; revision: number; expected: string; text: string }
type ReviewDraft = {
  at: number
  reviewId: string
  form: Form
  corrections: Record<string, CorrectionDraft>
  supplies: Record<string, SupplyDraft>
  approval?: Approval
}
type Recovery = { key: string; raw: string; revision: number; draft: ReviewDraft }

const instructionLimit = 2000
const correctionLimit = 300
const reviewIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const pollInterval = 2000
const requestTimeout = 15000

function defaultProblem({
  online,
  signedIn,
  accountChanged,
}: Pick<Snapshot, 'online' | 'signedIn' | 'accountChanged'>) {
  return accountProblem({
    provider: 'codex',
    id: 'default',
    name: 'Default',
    online,
    signedIn: !!signedIn,
    accountChanged,
  })
}

// Hosts without a live connection snapshot can still check the default on
// opening or explicit recheck. Do not fetch a second snapshot on the desktop.
function useDefaultConnection(fallback: boolean) {
  const [check, refresh] = useState(0)
  const [problem, setProblem] = useState<string | undefined>('Checking connection')
  useEffect(() => {
    if (!fallback) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), requestTimeout)
    let active = true
    async function inspect() {
      try {
        const response = await fetch('/api/state', { cache: 'no-store', signal: controller.signal })
        if (!response.ok) throw Error()
        const snapshot: Snapshot = await response.json()
        if (!active) return
        const { accounts } = snapshot
        setProblem(
          accounts?.length
            ? accountProblem(accounts.find((a) => a.provider === 'codex' && a.id === 'default'))
            : defaultProblem(snapshot),
        )
      } catch {
        if (active) setProblem('Could not check connection')
      } finally {
        window.clearTimeout(timer)
      }
    }
    void inspect()
    return () => {
      active = false
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [fallback, check])
  return {
    problem,
    recheck: () => {
      setProblem('Checking connection')
      refresh((value) => value + 1)
    },
  }
}

const reviewLabel = { pending: 'Needs review', accepted: 'Accepted', declined: 'Declined' }

function needsReview(run: Run) {
  return run.status === 'complete' && !!run.output && (!run.review || run.review.decision === 'pending')
}

// A receipt from a later inspection can also resolve a lost response.
// Neither an earlier identical decision nor one after an undo counts.
function confirmsReview(state: State, action: ReportAction) {
  const job = state.jobs.find((item) => item.id === action.id)
  const review = job?.runs.find((item) => item.id === action.runId)?.review
  return review?.version === action.expected + 1 && review.decision === action.decision
}

function jobSummary(job: Job) {
  const when = job.dueAt && dateTime.format(job.dueAt)
  const decision = job.runs[0]?.review?.decision
  const reviewed = decision && decision !== 'pending' ? 'Report ' + decision + '.' : ''
  switch (job.status) {
    case 'failed':
      return job.plan.inputs.length
        ? 'Retry ready. Review the approved inputs in run history.'
        : 'Run failed. ' + (job.runs[0]?.error || 'Review the run history.')
    case 'running':
      return 'Drafting your report…'
    case 'needs-input': {
      const last = job.runs[0]?.status
      const outcome =
        last === 'complete'
          ? (reviewed || 'Draft ready.') + ' '
          : last === 'cancelled'
            ? 'Run cancelled. '
            : ''
      return outcome + 'Supply fresh inputs for ' + when + '.'
    }
    case 'scheduled':
      return when ? 'Scheduled for ' + when + '. Keep Relay running.' : 'Run queued.'
    case 'complete':
      return reviewed || 'Draft ready to review.'
    default:
      return 'Automation ' + statusLabel[job.status].toLowerCase() + '.'
  }
}
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const statusLabel: Record<Job['status'], string> = {
  scheduled: 'Scheduled',
  paused: 'Paused',
  disabled: 'Disabled',
  'needs-input': 'Needs fresh inputs',
  running: 'Running',
  complete: 'Complete',
  failed: 'Failed',
  cancelled: 'Cancelled',
}
const commandLabel: Record<Command, string> = {
  pause: 'Pause',
  disable: 'Disable',
  cancel: 'Cancel run',
  retry: 'Retry',
  resume: 'Resume',
}
const fresh = (fields: string[]) => fields.map(() => '')

function recoveryCopies(prefix: string): Recovery[] {
  const copies: Recovery[] = []
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(prefix)) continue
      const revision = Number(key.slice(prefix.length).split(':')[0])
      if (!Number.isSafeInteger(revision) || revision < 1) continue
      const raw = localStorage.getItem(key)
      if (!raw) continue
      try {
        const draft: ReviewDraft = JSON.parse(raw)
        const form = draft?.form
        // Before reviews carried an ID, every backup already had a UUID.
        // Reopening that same backup in competing windows must agree on it.
        const reviewId = draft?.reviewId ?? key.slice(key.lastIndexOf(':') + 1)
        const inputValues = (value: unknown) =>
          Array.isArray(value) &&
          value.length >= 1 &&
          value.length <= 6 &&
          value.every((input) => typeof input === 'string' && input.length <= inputLimit)
        if (
          form &&
          typeof reviewId === 'string' &&
          reviewIdPattern.test(reviewId) &&
          Number.isSafeInteger(draft.at) &&
          draft.at > 0 &&
          draft.at < 8.64e15 &&
          typeof form.instructions === 'string' &&
          form.instructions.length <= instructionLimit &&
          typeof form.preference === 'string' &&
          form.preference.length <= instructionLimit &&
          typeof form.includePreference === 'boolean' &&
          typeof form.account === 'string' &&
          /^(?:[A-Za-z0-9_-]{1,40})?$/.test(form.account) &&
          typeof form.due === 'string' &&
          form.due.length <= 32 &&
          inputValues(form.inputs) &&
          draft.corrections &&
          typeof draft.corrections === 'object' &&
          Object.values(draft.corrections).every(
            (entry) =>
              entry &&
              typeof entry.title === 'string' &&
              entry.title.length <= 160 &&
              Number.isSafeInteger(entry.revision) &&
              entry.revision > 0 &&
              typeof entry.expected === 'string' &&
              entry.expected.length <= correctionLimit &&
              typeof entry.text === 'string' &&
              entry.text.length <= correctionLimit,
          ) &&
          draft.supplies &&
          typeof draft.supplies === 'object' &&
          Object.values(draft.supplies).every(
            (entry) =>
              entry &&
              Number.isSafeInteger(entry.generation) &&
              entry.generation >= 1 &&
              inputValues(entry.inputs),
          ) &&
          (draft.approval === undefined ||
            (draft.approval &&
              typeof draft.approval.key === 'string' &&
              /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
                draft.approval.id,
              )))
        )
          copies.push({ key, raw, revision, draft: { ...draft, reviewId } })
      } catch {
        // Leave malformed copies alone.
      }
    }
  } catch {
    return []
  }
  return copies.sort((left, right) => right.draft.at - left.draft.at)
}

function reviewText({ form, corrections, supplies }: ReviewDraft, fields?: string[]) {
  return [
    ...form.inputs.map(
      (text, index) => text && (fields?.[index] ?? 'Fresh input ' + (index + 1)) + '\n' + text,
    ),
    'Reusable instructions\n' + form.instructions,
    form.preference &&
      (form.includePreference ? 'Preference' : 'Preference (excluded)') + '\n' + form.preference,
    form.due && 'Proposed time\n' + form.due,
    ...Object.values(corrections).map(({ title, text }) => 'Correction for ' + title + '\n' + text),
    ...Object.values(supplies).flatMap(({ inputs }) =>
      inputs.map((text, index) => text && 'Next run input ' + (index + 1) + '\n' + text),
    ),
  ]
    .filter(Boolean)
    .join('\n\n')
}

function canRun(inputs: string[], fields: string[]) {
  return (
    inputs.length === fields.length && inputs.every((input) => !!input.trim() && validText(input, inputLimit))
  )
}

function scheduleTime(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(value)) return null
  const date = new Date(value)
  const time = date.getTime()
  if (!Number.isFinite(time) || time <= Date.now()) return null
  const local = new Date(time - date.getTimezoneOffset() * 60_000).toISOString().slice(0, value.length)
  return local === value ? time : null
}

function planFor(form: Form): Plan {
  return {
    instructions: form.instructions,
    preference: form.includePreference ? form.preference : '',
    inputs: form.inputs,
    account: form.account,
  }
}

function approvalKey(action: 'once' | 'schedule', revision: number, plan: Plan, dueAt: number | null) {
  return JSON.stringify({ action, revision, plan, dueAt })
}

function Inputs({
  fields,
  values,
  prefix,
  write,
}: {
  fields: string[]
  values: string[]
  prefix: string
  write: (next: string[]) => void
}) {
  return (
    <div className="automation-inputs">
      {fields.map((field, index) => (
        <label key={field}>
          <span>{field}</span>
          <textarea
            aria-label={prefix + field}
            rows={2}
            maxLength={inputLimit}
            value={values[index] ?? ''}
            onChange={(event) =>
              write(
                fields.map((_, position) =>
                  position === index ? event.target.value : (values[position] ?? ''),
                ),
              )
            }
          />
        </label>
      ))}
    </div>
  )
}

// A peer window's new approvals arrive newest first. Keep existing targets
// in place until this dialog closes, even when a write races a refresh.
function refreshHistory(previous: State | undefined, next: State): State {
  if (!previous?.jobs.length) return next
  const incoming = new Map(next.jobs.map((job) => [job.id, job]))
  const jobs: Job[] = []
  for (const prior of previous.jobs) {
    const updated = incoming.get(prior.id)
    if (updated) jobs.push(updated)
    incoming.delete(prior.id)
  }
  return { ...next, jobs: jobs.concat([...incoming.values()]) }
}

function ApprovedInputs({ job, children }: { job: Job; children: ReactNode }) {
  const [review, setReview] = useState<SupplyDraft>()
  // Pause and resume advance the generation without changing the approval.
  // Keep the disclosure in place, but never reveal replacement inputs on a poll.
  const open =
    !!review &&
    review.inputs.length === job.plan.inputs.length &&
    review.inputs.every((value, index) => value === job.plan.inputs[index])
  if (review && !open) setReview(undefined)
  return (
    <details open={open}>
      <summary
        onClick={(event) => {
          event.preventDefault()
          setReview(open ? undefined : { generation: job.generation, inputs: job.plan.inputs })
        }}
      >
        Approved inputs
        {open && review.generation !== job.generation && (
          <span role="status">Schedule updated · {statusLabel[job.status]} · Inputs unchanged</span>
        )}
      </summary>
      {open && children}
    </details>
  )
}

function ReportReview({
  job,
  run,
  locked,
  submit,
  description,
  open,
}: {
  job: Job
  run: Run
  locked: boolean
  submit: Submit
  description?: string
  open: () => void
}) {
  const info = useId()
  const status = useRef<HTMLParagraphElement>(null)
  const expected = run.review?.version ?? 0
  const decision = run.review?.decision ?? 'pending'
  function decide(next: ReportDecision) {
    void submit({ action: 'review-report', id: job.id, runId: run.id, decision: next, expected }, () => {
      const target = status.current
      if (
        target &&
        (document.activeElement === document.body || target.parentElement?.contains(document.activeElement))
      ) {
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'nearest' })
      }
    })
  }
  return (
    <div className="automation-report">
      <p id={info} role="status" ref={status} tabIndex={-1}>
        {decision === 'pending'
          ? 'Review the original report. Your decision stays here and sends nothing.'
          : 'Report ' + decision + '. Saved copies and schedules are unchanged.'}
      </p>
      <div className="automation-row">
        {/* Replace the action targets on every decision, including a peer undo. */}
        <div className="automation-row" key={expected}>
          {decision === 'pending' ? (
            <>
              <button
                type="button"
                className="btn primary"
                disabled={locked}
                aria-describedby={info}
                onClick={() => decide('accepted')}
              >
                Accept report
              </button>
              <button
                type="button"
                className="btn"
                disabled={locked}
                aria-describedby={info}
                onClick={() => decide('declined')}
              >
                Decline report
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={locked}
              aria-describedby={info}
              onClick={() => decide('pending')}
            >
              Undo decision
            </button>
          )}
        </div>
        <button type="button" className="btn" disabled={locked} onClick={open} aria-describedby={description}>
          Open as draft
        </button>
      </div>
    </div>
  )
}

function JobCard({
  job,
  label,
  version,
  locked,
  supply,
  accountLabel,
  connectionProblem,
  write,
  submit,
  clear,
  openDraft,
  historyNote,
}: {
  job: Job
  label: string
  version: Version
  locked: boolean
  supply?: SupplyDraft
  accountLabel: string
  connectionProblem?: string
  write: (inputs: string[]) => void
  submit: Submit
  clear: () => void
  openDraft: (job: Job, run: Run) => void
  historyNote?: Props['historyNote']
}) {
  const headingId = useId()
  const weekly = job.dueAt !== null
  const current = job.revision === version.revision
  const readyToRetry = canRun(job.plan.inputs, version.routine.fields)
  const needsInputs = current && (job.status === 'needs-input' || (job.status === 'failed' && !readyToRetry))
  const outdatedSupply = !!supply && (supply.generation !== job.generation || !needsInputs)
  const inputs = supply?.inputs ?? fresh(version.routine.fields)
  const approvedInputs = current && readyToRetry && (
    <dl className="automation-previous" tabIndex={job.status === 'failed' ? 0 : undefined}>
      {job.plan.inputs.map((value, index) => (
        <div key={index}>
          <dt>{version.routine.fields[index]}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  )
  const commands: Command[] = []
  if (job.status === 'scheduled' || job.status === 'needs-input' || (weekly && job.status === 'running'))
    commands.push('pause')
  if (job.status === 'paused') commands.push('resume')
  if (job.status === 'running') commands.push('cancel')
  if (job.status === 'failed') commands.push('retry')
  if (weekly && !['disabled', 'cancelled', 'complete'].includes(job.status)) commands.push('disable')
  const next = weekly && !['disabled', 'cancelled', 'complete'].includes(job.status)
  return (
    <article className="automation-job" tabIndex={-1} data-job={job.id} aria-labelledby={headingId}>
      <div className="automation-row automation-job-heading">
        <h3 id={headingId}>
          {weekly
            ? 'Weekly automation'
            : ['disabled', 'cancelled'].includes(job.status)
              ? 'Automation'
              : 'One-time run'}{' '}
          <span className="automation-reference">#{label}</span>
        </h3>
        <span className="automation-status" data-status={job.status}>
          {statusLabel[job.status]}
        </span>
      </div>
      <p>
        <strong>Codex account</strong> · <bdi>{accountLabel}</bdi>
      </p>
      {next && (
        <p>
          <strong>{job.status === 'paused' ? 'Scheduled time' : 'Next run'}</strong> ·{' '}
          {dateTime.format(job.dueAt!)}
        </p>
      )}
      {!current && <p>Approved for version {job.revision}. Approve a new plan to run the current version.</p>}
      <details>
        <summary>Approved instructions</summary>
        <pre tabIndex={0}>{job.plan.instructions}</pre>
        {job.plan.preference && (
          <p>
            <strong>Preference</strong> · {job.plan.preference}
          </p>
        )}
      </details>
      {approvedInputs && (job.status === 'scheduled' || job.status === 'paused') && (
        <ApprovedInputs job={job}>{approvedInputs}</ApprovedInputs>
      )}
      {approvedInputs && job.status === 'failed' && (
        <section className="automation-approved" aria-label="Approved retry inputs">
          <h3>
            Approved inputs for <bdi>{accountLabel}</bdi>
          </h3>
          {approvedInputs}
          {!outdatedSupply && <p>Fresh inputs supplied. Select Retry to run again.</p>}
        </section>
      )}
      {connectionProblem &&
        current &&
        (needsInputs || job.status === 'failed' || job.status === 'paused') && (
          <p>Approved account · {connectionProblem}. Reconnect it before continuing.</p>
        )}
      {weekly && job.status === 'running' && (
        <p>Cancel run stops this draft only. Pause or disable to also stop future runs.</p>
      )}
      {commands.length > 0 && (
        <div className="automation-row automation-commands">
          {commands.map((action) => (
            <button
              // A missed poll can leave the same command visible for a different
              // attempt or new inputs. Never carry focus or a hover into that action.
              key={
                action === 'retry' || action === 'resume' || action === 'cancel'
                  ? action + job.generation
                  : action
              }
              type="button"
              className="btn"
              aria-describedby={headingId}
              disabled={
                locked ||
                ((!current || !!connectionProblem) && (action === 'resume' || action === 'retry')) ||
                (action === 'retry' && (!readyToRetry || outdatedSupply))
              }
              onClick={() => void submit({ action, id: job.id, generation: job.generation })}
            >
              {commandLabel[action]}
            </button>
          ))}
        </div>
      )}
      {outdatedSupply && (
        <div className="automation-feedback">
          <p role="alert">
            The automation changed after these inputs were entered. Review or discard them before entering
            fresh inputs.
          </p>
          <details>
            <summary>Review previous inputs</summary>
            <dl className="automation-previous">
              {inputs.map((text, index) => (
                <div key={index}>
                  <dt>{current ? version.routine.fields[index] : 'Field ' + (index + 1)}</dt>
                  <dd>{text || 'Empty'}</dd>
                </div>
              ))}
            </dl>
          </details>
          <button type="button" className="btn" disabled={locked} onClick={clear}>
            Discard previous inputs
          </button>
        </div>
      )}
      {needsInputs && !outdatedSupply && (
        <fieldset className="automation-supply" disabled={locked}>
          <legend>Fresh inputs for the next run</legend>
          {job.status === 'failed' && <p>Supply fresh inputs before retrying.</p>}
          {weekly && <p>Keep Relay running. Restarting clears pending inputs.</p>}
          <Inputs fields={version.routine.fields} values={inputs} prefix="Next run " write={write} />
          <button
            type="button"
            className="btn primary"
            disabled={!!connectionProblem || !canRun(inputs, version.routine.fields)}
            onClick={() => {
              if (supply?.generation === job.generation)
                void submit({ action: 'supply', id: job.id, generation: supply.generation, inputs }, clear)
            }}
          >
            Supply fresh inputs
          </button>
        </fieldset>
      )}
      {job.runs.length > 0 && (
        <div className="automation-runs">
          {job.runs.map((run) => {
            const note = run.status === 'complete' && historyNote?.(job, run)
            const matchId = note ? `${headingId}-saved-${run.id}` : undefined
            return (
              <details key={run.id} data-run={run.id}>
                <summary>
                  <strong>{run.title || statusLabel[run.status]}</strong>
                  {run.status === 'complete' && run.output ? (
                    <span data-decision={run.review?.decision ?? 'pending'}>
                      {reviewLabel[run.review?.decision ?? 'pending']}
                    </span>
                  ) : run.title ? (
                    <span>{statusLabel[run.status]}</span>
                  ) : null}
                  <time>{dateTime.format(run.at)}</time>
                </summary>
                {run.error && <p>{run.error}</p>}
                {run.output && <pre tabIndex={0}>{run.output}</pre>}
                {matchId && (
                  <p role="status" id={matchId}>
                    {note}
                  </p>
                )}
                {run.status === 'complete' && run.output && (
                  <ReportReview
                    job={job}
                    run={run}
                    locked={locked}
                    submit={submit}
                    open={() => openDraft(job, run)}
                    description={matchId}
                  />
                )}
              </details>
            )
          })}
        </div>
      )}
    </article>
  )
}

export default function Automations({
  space,
  version,
  accounts,
  connection,
  close,
  useDraft,
  historyNote,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const instructions = useRef<HTMLTextAreaElement>(null)
  const history = useRef<HTMLHeadingElement>(null)
  const warningId = useId()
  const fallback = useDefaultConnection(!accounts?.length && !connection)
  const [recent, setRecent] = useState<string>()
  const [expanded, setExpanded] = useState(false)
  const [exampleId, showExample] = useState<string>()
  const exampleTrigger = useRef<HTMLButtonElement>(null)
  const learningHeading = useRef<HTMLHeadingElement>(null)
  function openExample(id: string, trigger: HTMLButtonElement) {
    trigger.focus({ preventScroll: true })
    exampleTrigger.current = trigger
    showExample(id)
  }
  const [replacement, setReplacement] = useState<string>()
  const pointer = useRef<{ x: number; y: number; button: Element }>(undefined)
  const readable = useRef<AbortController>(undefined)
  const writable = useRef<AbortController>(undefined)
  const approval = useRef<Approval>(undefined)
  const outstanding = useRef<{ id: string; form: Form; action: 'once' | 'schedule' }>(undefined)
  const [snapshot, setSnapshot] = useState<State>()
  const [readError, setReadError] = useState('')
  const [failure, setError] = useState<string | { attempted: ReportAction; message: string }>('')
  const [reconnection, setReconnection] = useState<'checking' | 'checked' | 'connected'>()
  const checking = reconnection === 'checking'
  const accountSelect = useRef<HTMLSelectElement>(null)
  const reconnectButton = useRef<HTMLButtonElement>(null)
  const error = typeof failure === 'string' ? failure : failure.message
  const [pending, setPending] = useState<Action['action']>()
  const [learningChoice, chooseLearning] = useState<boolean>()
  const [approvedVersion] = useState(version)
  const workspaceAccount = useDesignAccount(space, accounts)
  const fields = approvedVersion.routine.fields
  const stale = version.revision !== approvedVersion.revision
  const [form, setForm] = useState<Form>(() => ({
    instructions: version.routine.instructions,
    preference: '',
    includePreference: false,
    inputs: fresh(fields),
    account: workspaceAccount.account ?? '',
    due: '',
  }))
  const [clean, setClean] = useState(form)
  const [corrections, setCorrections] = useState<Record<string, CorrectionDraft>>({})
  const [supplies, setSupplies] = useState<Record<string, SupplyDraft>>({})
  const [forgetAll, confirmForgetAll] = useState(false)
  const [exit, setExit] = useState<Exit>()
  const discard = useRef<HTMLButtonElement>(null)
  const focusAfterRender = useRef<HTMLElement | null>(null)
  const [prefix] = useState(() => 'relay:automation-review:v1:' + space + ':')
  const [reviewKey] = useState(() => prefix + version.revision + ':' + crypto.randomUUID())
  // Each window owns its backup. Copies of one review share a single approval.
  const [reviewId, setReviewId] = useState<string>(() => crypto.randomUUID())
  const [recoveries, setRecoveries] = useState(() => recoveryCopies(prefix))
  const [backedUp, setBackedUp] = useState(false)
  useLayoutEffect(() => holdBackup(reviewKey), [reviewKey])

  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    return () => box.close()
  }, [])
  useLayoutEffect(() => {
    if (exit) discard.current?.focus()
  }, [exit])
  // Wait for the plan to be enabled again after a dismissal or close prompt.
  useLayoutEffect(() => {
    if (exit || pending || !focusAfterRender.current) return
    const target = focusAfterRender.current
    focusAfterRender.current = null
    if (!target.isConnected || target.matches(':disabled')) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: target instanceof HTMLButtonElement ? 'nearest' : 'center' })
  })

  const inspect = useCallback(async () => {
    if (readable.current || writable.current) return
    const controller = new AbortController()
    readable.current = controller
    const timer = window.setTimeout(() => controller.abort(), requestTimeout)
    try {
      const { result } = await deskRequest('/automations', { space, action: 'inspect' }, controller.signal)
      if (controller.signal.aborted) return
      setSnapshot((previous) => refreshHistory(previous, result))
      setError((previous) =>
        typeof previous !== 'string' && confirmsReview(result, previous.attempted) ? '' : previous,
      )
      setReadError('')
    } catch (cause) {
      if (readable.current === controller)
        setReadError(
          controller.signal.aborted
            ? 'Checking automations timed out.'
            : cause instanceof Error
              ? cause.message
              : 'Could not check local automations.',
        )
    } finally {
      window.clearTimeout(timer)
      if (readable.current === controller) readable.current = undefined
    }
  }, [space])

  useEffect(() => {
    void inspect()
    const timer = window.setInterval(inspect, pollInterval)
    return () => {
      window.clearInterval(timer)
      readable.current?.abort()
      readable.current = undefined
      writable.current?.abort()
      writable.current = undefined
    }
  }, [inspect])

  const learning = snapshot?.learning
  const observed = learning?.observations ?? []
  const exampleRef = displayId(observed.map(({ id }) => id))
  const titles = new Set<string>()
  const duplicates = new Set<string>()
  for (const { title } of observed) {
    if (titles.has(title)) duplicates.add(title)
    titles.add(title)
  }
  function exampleLabel(id: string, title: string) {
    return duplicates.has(title) ? title + ' · ' + exampleRef(id) : title
  }
  const selectedExample = observed.find(({ id }) => id === exampleId)
  const visibleExamples = expanded
    ? observed
    : observed.filter(({ id }, index) => index < 3 || !!corrections[id])
  const jobs = snapshot?.jobs ?? []
  const jobLabel = displayId(jobs.map((job) => job.id))
  const approvedReview = jobs.find((job) => job.reviewId === reviewId)
  // A lost acknowledgment may be followed by a successful local inspection.
  // Recognize the exact approval once, without replaying it or erasing later edits.
  useLayoutEffect(() => {
    const submitted = outstanding.current
    if (!submitted || pending) return
    const receipt = approvedReview ?? snapshot?.jobs.find((job) => !job.reviewId && job.id === submitted.id)
    if (!receipt) return
    outstanding.current = undefined
    setRecent(receipt.id)
    setError('')
    if (receipt.id !== submitted.id || form !== submitted.form) return
    approval.current = undefined
    setReviewId(crypto.randomUUID())
    const next = { ...form, inputs: fresh(fields), due: submitted.action === 'schedule' ? '' : form.due }
    setForm(next)
    // A receipt covers only what was approved. Keep an excluded preference
    // recoverable even when the receipt arrives after reopening the review.
    setClean({ ...next, preference: planFor(next).preference, due: '' })
  }, [approvedReview, snapshot, pending, form, fields])
  const currentJob =
    approvedReview ??
    jobs.find((job) => job.id === recent) ??
    jobs.find((job) => job.status === 'failed' || job.status === 'needs-input') ??
    jobs[0]
  const blocked = jobs.filter((job) => job.status === 'failed' || job.status === 'needs-input').length
  const pendingReport = currentJob?.runs.find(needsReview)
  function jumpToJob() {
    if (!currentJob) return
    const card = dialog.current?.querySelector<HTMLElement>('[data-job="' + CSS.escape(currentJob.id) + '"]')
    if (pendingReport) {
      const details = card?.querySelector<HTMLDetailsElement>(
        '[data-run="' + CSS.escape(pendingReport.id) + '"]',
      )
      if (details) {
        details.open = true
        details.querySelector('summary')?.focus({ preventScroll: true })
        details.scrollIntoView({ block: 'start' })
        return
      }
    }
    card?.focus()
    card?.scrollIntoView({ block: 'start' })
  }
  const detached = Object.entries(corrections).filter(([id]) => !observed.some((item) => item.id === id))
  const suggestion = snapshot?.suggestion?.revision === version.revision ? snapshot.suggestion : undefined
  const dirty =
    JSON.stringify(form) !== JSON.stringify(clean) ||
    Object.keys(corrections).length > 0 ||
    Object.values(supplies).some(({ inputs }) => inputs.some((input) => input !== ''))

  function saveReview() {
    try {
      if (dirty)
        localStorage.setItem(
          reviewKey,
          JSON.stringify({
            at: Date.now(),
            reviewId,
            form,
            corrections,
            supplies,
            approval: approval.current,
          }),
        )
      else localStorage.removeItem(reviewKey)
      setBackedUp(dirty)
      return true
    } catch {
      setBackedUp(false)
      return false
    }
  }
  useLayoutEffect(() => {
    saveReview()
  }, [dirty, form, corrections, supplies, reviewKey, reviewId])
  useEffect(() => {
    function keepOpenCopy(event: StorageEvent) {
      if (dirty && event.key === reviewKey && event.newValue === null) saveReview()
    }
    window.addEventListener('storage', keepOpenCopy)
    return () => window.removeEventListener('storage', keepOpenCopy)
  }, [dirty, form, corrections, supplies, reviewKey, reviewId])
  useLayoutEffect(() => {
    if (!(dirty && !backedUp) && !pending) return
    const protect = protectWork()
    protect(true)
    return () => protect(false)
  }, [dirty, backedUp, pending])

  const focusRestored = useRef(false)
  useLayoutEffect(() => {
    if (!focusRestored.current) return
    focusRestored.current = false
    const field =
      dialog.current?.querySelector<HTMLTextAreaElement>('[data-correction-draft]') ?? instructions.current
    field?.focus({ preventScroll: true })
    field?.scrollIntoView({ block: 'center' })
  })

  function restore(copy: Recovery) {
    if (
      dirty ||
      pending ||
      stale ||
      copy.revision !== version.revision ||
      copy.draft.form.inputs.length !== fields.length
    )
      return
    try {
      if (localStorage.getItem(copy.key) !== copy.raw) {
        setRecoveries(recoveryCopies(prefix).filter(({ key }) => key !== reviewKey))
        setError('That review changed in another window. Choose the latest copy.')
        return
      }
      const { draft } = copy
      const plan = planFor(draft.form)
      const due = new Date(draft.form.due).getTime()
      const approvedKey = draft.approval?.key
      const action =
        approvedKey === approvalKey('once', version.revision, plan, null)
          ? 'once'
          : Number.isFinite(due) && approvedKey === approvalKey('schedule', version.revision, plan, due)
            ? 'schedule'
            : undefined
      localStorage.setItem(reviewKey, JSON.stringify(draft))
      // Commit the new backup before retiring an inactive source. If cleanup
      // fails, leave both copies available rather than risk losing an edit.
      void retireBackup(copy).catch(() => {})
      setReviewId(draft.reviewId)
      approval.current = draft.approval
      // Reconcile the original window's receipt even if the first inspection
      // raced the request. A different window's approval cannot clear our form.
      outstanding.current =
        action && draft.approval ? { id: draft.approval.id, action, form: draft.form } : undefined
      setForm(draft.form)
      setCorrections(draft.corrections)
      focusRestored.current = true
      setSupplies(draft.supplies)
      setRecoveries((previous) => previous.filter(({ key }) => key !== copy.key))
      setError('')
    } catch {
      setError('Could not reopen that local review. Your saved copy is still available.')
    }
  }

  async function discardRecovery(copy: Recovery) {
    try {
      const result = await retireBackup(copy)
      if (result === 'open') {
        setError('This review is open in another window. Close it there before discarding it.')
        return
      }
      if (result === 'changed') {
        setRecoveries(recoveryCopies(prefix).filter(({ key }) => key !== reviewKey))
        setError('That review changed in another window.')
        return
      }
      setRecoveries((previous) => previous.filter(({ key }) => key !== copy.key))
    } catch {
      setError('Could not discard the saved review.')
    }
  }

  function clearCorrection(id: string) {
    setCorrections((old) => {
      const next = { ...old }
      delete next[id]
      return next
    })
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setError('')
    } catch {
      setError('Select the saved text to copy it.')
    }
  }

  const submit: Submit = async (action, success) => {
    if (writable.current) return
    readable.current?.abort()
    readable.current = undefined
    const controller = new AbortController()
    writable.current = controller
    const timer = window.setTimeout(() => controller.abort(), requestTimeout)
    let recheck = false
    if (!checking) setReconnection(undefined)
    const origin = document.activeElement
    setPending(action.action)
    setError('')
    try {
      const { result } = await deskRequest('/automations', { space, ...action }, controller.signal)
      if (controller.signal.aborted) return
      if (action.action === 'review-report' && !confirmsReview(result, action))
        throw Error('Decision unconfirmed. Check the report in Run history.')
      setSnapshot((previous) => refreshHistory(previous, result))
      setReadError('')
      if ('id' in action && result.jobs.some((job: Job) => job.id === action.id)) setRecent(action.id)
      success?.()
    } catch (cause) {
      if (writable.current === controller) {
        const message = controller.signal.aborted
          ? 'Change unconfirmed. Check the latest status before trying again.'
          : cause instanceof Error
            ? cause.message
            : 'Could not update the automation.'
        // Pending writes disable their buttons. If that dropped keyboard
        // focus, return to the same control, never a replacement decision.
        if (
          origin instanceof HTMLButtonElement &&
          dialog.current?.contains(origin) &&
          document.activeElement === document.body
        )
          focusAfterRender.current = origin
        recheck = action.action === 'review-report'
        setError(action.action === 'review-report' ? { attempted: action, message } : message)
      }
    } finally {
      window.clearTimeout(timer)
      if (writable.current === controller) {
        writable.current = undefined
        setPending(undefined)
        if (recheck) void inspect()
      }
    }
  }

  function leave(next: Exit, discardEdits = false) {
    try {
      if (!discardEdits && dirty && !saveReview()) {
        setError('Could not save these edits on this device. Copy your text before leaving.')
        setExit(undefined)
        return
      }
      if (next !== 'close') useDraft(next.job, next.run)
      if (discardEdits && backedUp) localStorage.removeItem(reviewKey)
      if (next === 'close') close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not open this draft.')
      setExit(undefined)
    }
  }

  function requestExit(next: Exit) {
    if (writable.current) return
    if (!dirty) return leave(next)
    if (
      !exit &&
      document.activeElement instanceof HTMLElement &&
      dialog.current?.contains(document.activeElement)
    )
      focusAfterRender.current = document.activeElement
    setExit(next)
  }

  function cancel() {
    if (exit) setExit(undefined)
    else requestExit('close')
  }

  function reviewSteps(steps?: string) {
    focusAfterRender.current = instructions.current
    setReplacement(undefined)
    if (steps !== undefined) patchForm({ instructions: steps })
  }

  function patchForm(patch: Partial<Form>) {
    setForm((previous) => ({ ...previous, ...patch }))
  }

  const selectedPreference = form.includePreference ? form.preference : ''
  const length = form.instructions.length + (selectedPreference ? selectedPreference.length + 2 : 0)
  const overLimit = length > instructionLimit
  const date = scheduleTime(form.due)
  const codex = workspaceAccount.choices
  const accountLabel = workspaceAccount.accountLabel
  const account = codex.find(({ id }) => id === (form.account || 'default'))
  function accountIssue(id: string) {
    if (connection?.disconnected) return 'Reconnecting to Relay'
    if (!accounts?.length && (!id || id === 'default'))
      return connection ? defaultProblem(connection) : fallback.problem
    return accountProblem(codex.find((item) => item.id === (id || 'default')))
  }
  const problem = accountIssue(form.account)
  const canReconnect = !!connection?.reconnect && (problem === 'Offline' || problem === 'Signed out')
  async function reconnect() {
    if (!connection || !canReconnect || checking) return
    setReconnection('checking')
    setError('')
    try {
      await connection.reconnect()
    } catch {
      // Refreshing all profiles can fail or partially succeed. The selected
      // account's live state is authoritative in either case.
    }
    setReconnection('checked')
  }
  useLayoutEffect(() => {
    if (problem && reconnection === 'connected') setReconnection(undefined)
    if (reconnection !== 'checked' || canReconnect) return
    setReconnection(problem ? undefined : 'connected')
    // Return to the account, never to a button that would run or schedule work.
    if (!exit && document.activeElement === document.body) accountSelect.current?.focus()
  }, [reconnection, canReconnect, exit, problem])
  const ready =
    !checking &&
    !stale &&
    !approvedReview &&
    !pending &&
    !problem &&
    !overLimit &&
    !!form.instructions.trim() &&
    validText(form.instructions, instructionLimit) &&
    (!form.includePreference || (!!form.preference.trim() && validText(form.preference, instructionLimit))) &&
    canRun(form.inputs, fields)

  function run(action: 'once' | 'schedule') {
    const dueAt = action === 'once' ? null : scheduleTime(form.due)
    if (!ready || (action === 'schedule' && dueAt === null)) return
    const plan = planFor(form)
    const key = approvalKey(action, version.revision, plan, dueAt)
    if (approval.current?.key !== key) approval.current = { key, id: crypto.randomUUID() }
    outstanding.current = { id: approval.current.id, action, form }
    saveReview()
    void submit({ action, id: approval.current.id, reviewId, revision: version.revision, plan, dueAt })
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="automation-dialog"
      aria-label="Automations"
      onKeyDown={(event) => {
        event.stopPropagation()
        // A held Return must never retry when a failed approval regains focus.
        if (event.repeat && event.key === 'Enter' && event.target instanceof HTMLButtonElement)
          event.preventDefault()
        // Repeated native dismissals can close the dialog without a cancelable event.
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && !event.defaultPrevented) {
          event.preventDefault()
          if (!event.repeat) cancel()
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        cancel()
      }}
    >
      <header className="automation-header">
        <span className="automation-icon">
          <Repeat2 size={21} aria-hidden="true" />
        </span>
        <div>
          <h1>Automations</h1>
          <p>{version.routine.name}</p>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close automations"
          disabled={!!pending}
          onClick={() => requestExit('close')}
        >
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      {exit && (
        <div className="automation-confirm" role="status">
          <p>Keep your unfinished automation edits for later?</p>
          <div className="automation-row">
            <button ref={discard} className="btn" type="button" onClick={() => setExit(undefined)}>
              Keep editing
            </button>
            {backedUp && (
              <button className="btn primary" type="button" onClick={() => leave(exit)}>
                {exit === 'close' ? 'Keep for later' : 'Keep edits and open draft'}
              </button>
            )}
            <button className="btn" type="button" onClick={() => leave(exit, true)}>
              {exit === 'close' ? 'Discard and close' : 'Discard and open draft'}
            </button>
          </div>
        </div>
      )}
      <div className="automation-overview" hidden={!!exit}>
        {snapshot && (
          <div className="automation-row">
            <button
              type="button"
              className="btn"
              disabled={!!pending || stale}
              onClick={() => instructions.current?.focus()}
            >
              Go to plan
            </button>
            <button type="button" className="btn" onClick={() => history.current?.focus()}>
              Run history
              {blocked ? ' · ' + blocked + (blocked === 1 ? ' needs attention' : ' need attention') : ''}
            </button>
            {canReconnect && (
              <button
                type="button"
                className="btn"
                disabled={!!pending || stale || checking}
                onClick={() => {
                  reconnectButton.current?.focus({ preventScroll: true })
                  reconnectButton.current?.scrollIntoView({ block: 'center' })
                }}
              >
                Connection
              </button>
            )}
            {currentJob && (
              <button type="button" className="link" onClick={jumpToJob}>
                {pendingReport ? 'Review report' : 'View run'}
              </button>
            )}
          </div>
        )}
        {pending ? (
          <p role="status">Saving your change…</p>
        ) : (
          currentJob &&
          !error &&
          !readError && (
            <p data-failed={currentJob.status === 'failed'} role="status">
              {jobs.length > 1 && <span>#{jobLabel(currentJob.id)} · </span>}
              {jobSummary(currentJob)}
            </p>
          )
        )}
        {snapshot && !pending && !currentJob && !error && !readError && problem && (
          <p role="status">
            {checking
              ? 'Reconnecting…'
              : canReconnect
                ? accountLabel(form.account) + ' · ' + problem
                : 'Codex · ' + problem}
          </p>
        )}
        {!snapshot && !readError && <p role="status">Opening automations…</p>}
        {readError && (
          <div className="automation-feedback" role="alert">
            {readError}{' '}
            <button className="link" type="button" onClick={() => void inspect()}>
              Retry loading
            </button>
          </div>
        )}
        {error && (
          <p className="automation-feedback" role="alert">
            {error}
          </p>
        )}
        {stale && (
          <p className="automation-feedback" role="alert">
            The routine changed. Reopen Automations to approve the new version.
          </p>
        )}
        {approvedReview && !pending && !stale && (
          <div className="automation-feedback" role="alert">
            This review was already approved. Your edits are still here. Check run history before approving
            another run.{' '}
            <button
              type="button"
              className="link"
              onClick={() => {
                outstanding.current = undefined
                approval.current = undefined
                setReviewId(crypto.randomUUID())
                setError('')
                instructions.current?.focus()
              }}
            >
              Start a separate review
            </button>
          </div>
        )}
        {dirty && !backedUp && (
          <p className="automation-feedback" role="alert">
            Your automation edits are only in this window. Keep it open or copy your text.
          </p>
        )}
      </div>
      <div className="automation-body" inert={!!exit}>
        {snapshot && recoveries.length > 0 && (
          <section
            className="automation-section automation-recovery"
            aria-label="Unfinished automation reviews"
          >
            <h2>Unfinished automation reviews</h2>
            <p>Reopen a local review to continue editing before approving a run or schedule.</p>
            {recoveries.map((copy, index) =>
              copy.revision === version.revision && copy.draft.form.inputs.length === fields.length ? (
                <article className="automation-copy" key={copy.key}>
                  <button
                    type="button"
                    className="btn"
                    disabled={dirty || !!pending || stale}
                    onClick={() => restore(copy)}
                  >
                    Reopen review{recoveries.length > 1 && ' ' + (index + 1)} ·{' '}
                    {dateTime.format(copy.draft.at)}
                  </button>
                  <details>
                    <summary>Preview edits</summary>
                    <p>
                      Codex account · <bdi>{accountLabel(copy.draft.form.account)}</bdi>
                    </p>
                    <pre tabIndex={0}>{reviewText(copy.draft, fields)}</pre>
                  </details>
                </article>
              ) : (
                <details key={copy.key}>
                  <summary>
                    Review version {copy.revision} edits · {dateTime.format(copy.draft.at)}
                  </summary>
                  <p>
                    These edits belong to a previous routine version. Copy any details you need for a new
                    review.
                  </p>
                  <pre tabIndex={0}>{reviewText(copy.draft)}</pre>
                  <div className="automation-row">
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void copyText(reviewText(copy.draft))}
                    >
                      Copy previous review
                    </button>
                    <button type="button" className="link" onClick={() => discardRecovery(copy)}>
                      Discard previous review
                    </button>
                  </div>
                </details>
              ),
            )}
          </section>
        )}
        {snapshot && (
          <div className="automation-grid">
            <div className="automation-column">
              <section aria-label="Learning" className="automation-section">
                <h2 ref={learningHeading} tabIndex={-1}>
                  Learning
                </h2>
                <label className="automation-check">
                  <input
                    type="checkbox"
                    checked={learningChoice ?? learning?.enabled ?? false}
                    disabled={!!pending || stale}
                    onChange={(event) => {
                      const enabled = event.target.checked
                      chooseLearning(enabled)
                      void submit({ action: 'learning', enabled }).finally(() => chooseLearning(undefined))
                    }}
                  />
                  Learn from saved reports
                </label>
                <p>
                  Relay learns from reports saved after you turn this on and corrections you mark here. These
                  examples stay on this device.
                </p>
                {observed.length ? (
                  <div className="automation-observations">
                    <h3>Saved examples</h3>
                    {visibleExamples.map(({ id, title, createdAt, correction, revision }) => {
                      const draft = corrections[id]
                      const conflict =
                        !!draft && (draft.revision !== revision || draft.expected !== correction)
                      const value = draft?.text ?? correction
                      const editable =
                        !!learning?.enabled && !stale && revision === version.revision && !conflict
                      return (
                        <details key={id} open={draft ? true : undefined}>
                          <summary>
                            <strong>{exampleLabel(id, title)}</strong>
                            <time dateTime={new Date(createdAt).toISOString()}>
                              {dateTime.format(createdAt)}
                            </time>
                          </summary>
                          <button
                            type="button"
                            className="link"
                            aria-haspopup="dialog"
                            onClick={(event) => openExample(id, event.currentTarget)}
                          >
                            View saved report
                          </button>
                          <label>
                            <span>Correction</span>
                            <textarea
                              aria-label={'Correction for ' + exampleLabel(id, title)}
                              data-correction-draft={draft ? '' : undefined}
                              rows={2}
                              maxLength={correctionLimit}
                              value={value}
                              readOnly={!editable}
                              disabled={!!pending}
                              onChange={(event) => {
                                const text = event.target.value
                                setCorrections((old) => {
                                  const item = old[id] ?? { title, revision, expected: correction, text }
                                  if (text !== item.expected) return { ...old, [id]: { ...item, text } }
                                  const next = { ...old }
                                  delete next[id]
                                  return next
                                })
                              }}
                            />
                          </label>
                          <div className="automation-row">
                            <button
                              type="button"
                              className="btn"
                              disabled={
                                !!pending ||
                                !editable ||
                                value === correction ||
                                !validText(value, correctionLimit)
                              }
                              onClick={() => {
                                if (draft && editable)
                                  void submit(
                                    { action: 'correct', id, correction: value, expected: draft.expected },
                                    () => clearCorrection(id),
                                  )
                              }}
                            >
                              Save correction
                            </button>
                            <button
                              type="button"
                              className="link"
                              disabled={!!pending || stale}
                              onClick={() => void submit({ action: 'forget', id })}
                            >
                              Forget report
                            </button>
                          </div>
                          {conflict && (
                            <p role="alert">
                              The saved correction changed. Copy or discard your earlier text before marking a
                              new correction.
                            </p>
                          )}
                          {draft && !editable && (
                            <div className="automation-row">
                              <button className="btn" type="button" onClick={() => void copyText(draft.text)}>
                                Copy correction
                              </button>
                              <button className="link" type="button" onClick={() => clearCorrection(id)}>
                                Discard correction draft
                              </button>
                            </div>
                          )}
                        </details>
                      )
                    })}
                    {observed.length > 3 && (expanded || visibleExamples.length < observed.length) && (
                      <button className="link" type="button" onClick={() => setExpanded(!expanded)}>
                        {expanded ? 'Show recent examples' : 'Show all ' + observed.length + ' examples'}
                      </button>
                    )}
                    {forgetAll ? (
                      <div className="automation-row">
                        <span>Forget all learning examples?</span>
                        <button
                          type="button"
                          className="btn"
                          disabled={!!pending}
                          onClick={() => confirmForgetAll(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={!!pending || stale}
                          onClick={() =>
                            void submit({ action: 'forget', id: '*' }, () => confirmForgetAll(false))
                          }
                        >
                          Confirm forget all
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="link"
                        disabled={!!pending || stale}
                        onClick={() => confirmForgetAll(true)}
                      >
                        Forget all reports
                      </button>
                    )}
                  </div>
                ) : (
                  <p>No saved examples yet.</p>
                )}
                {detached.map(([id, draft]) => (
                  <details key={id} open>
                    <summary>Unfinished correction for {draft.title}</summary>
                    <p>The saved example was removed. Your unfinished text stays here to copy or discard.</p>
                    <pre tabIndex={0}>{draft.text}</pre>
                    <div className="automation-row">
                      <button className="btn" type="button" onClick={() => void copyText(draft.text)}>
                        Copy correction
                      </button>
                      <button className="link" type="button" onClick={() => clearCorrection(id)}>
                        Discard correction draft
                      </button>
                    </div>
                  </details>
                ))}
              </section>
              {suggestion && (
                <section aria-label="Suggested routine" className="automation-section automation-suggestion">
                  <h2>Suggested routine</h2>
                  <p>{suggestion.reason}</p>
                  <ul>
                    {suggestion.exampleIds.map((id) => (
                      <li key={id}>
                        <button
                          className="link"
                          type="button"
                          aria-haspopup="dialog"
                          onClick={(event) => openExample(id, event.currentTarget)}
                        >
                          {exampleLabel(
                            id,
                            observed.find((example) => example.id === id)?.title ?? 'Saved report',
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                  <pre tabIndex={0}>{suggestion.instructions}</pre>
                  {suggestion.preference && (
                    <p>
                      <strong>Repeated correction</strong> · {suggestion.preference}
                    </p>
                  )}
                  <div className="automation-row">
                    <button
                      type="button"
                      className="btn"
                      disabled={!!pending || stale}
                      onClick={() => {
                        if (
                          form.instructions !== approvedVersion.routine.instructions &&
                          form.instructions !== suggestion.instructions
                        )
                          setReplacement(suggestion.instructions)
                        else reviewSteps(suggestion.instructions)
                      }}
                    >
                      Use suggested steps
                    </button>
                    {replacement === suggestion.instructions && (
                      <div className="automation-row">
                        <p>Replace your edited instructions with the suggested steps?</p>
                        <button autoFocus type="button" className="btn" onClick={() => reviewSteps()}>
                          Keep my edits
                        </button>
                        <button
                          type="button"
                          className="btn"
                          disabled={!!pending || stale}
                          onClick={() => reviewSteps(suggestion.instructions)}
                        >
                          Replace instructions
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      className="link"
                      disabled={!!pending || stale}
                      onClick={({ currentTarget }) =>
                        void submit({ action: 'dismiss', id: suggestion.id }, () => {
                          if (
                            document.activeElement === document.body ||
                            document.activeElement === currentTarget
                          )
                            focusAfterRender.current = instructions.current
                        })
                      }
                    >
                      Dismiss suggestion
                    </button>
                  </div>
                </section>
              )}
            </div>
            <section aria-label="Review a plan" className="automation-section automation-plan">
              <h2>Review a plan</h2>
              <p>
                Codex receives the field labels, instructions and fresh inputs. Include a preference to send
                it with the instructions. Results return here as drafts for review.
              </p>
              <fieldset disabled={!!pending || stale}>
                <label>
                  <span>Reusable instructions</span>
                  <textarea
                    ref={instructions}
                    rows={5}
                    maxLength={instructionLimit}
                    value={form.instructions}
                    onChange={(event) => {
                      setReplacement(undefined)
                      patchForm({ instructions: event.target.value })
                    }}
                  />
                </label>
                {(suggestion?.preference || form.preference || form.includePreference) && (
                  <div className="automation-preference">
                    <label className="automation-check">
                      <input
                        type="checkbox"
                        checked={form.includePreference}
                        onChange={(event) => {
                          const includePreference = event.target.checked
                          const suggested = suggestion?.preference ?? ''
                          patchForm({
                            includePreference,
                            preference: includePreference
                              ? form.preference || suggested
                              : form.preference === suggested
                                ? ''
                                : form.preference,
                          })
                        }}
                      />
                      Include preference
                    </label>
                    {!form.includePreference && form.preference && (
                      <p>Your preference stays in this review. It won’t be sent to Codex.</p>
                    )}
                    {form.includePreference && (
                      <label>
                        <span>Preference</span>
                        <textarea
                          rows={2}
                          maxLength={instructionLimit}
                          value={form.preference}
                          onChange={(event) => patchForm({ preference: event.target.value })}
                        />
                      </label>
                    )}
                  </div>
                )}
                <p className="automation-length" role={overLimit ? 'alert' : undefined}>
                  {overLimit
                    ? 'Shorten the instructions and preference to 2,000 characters.'
                    : length.toLocaleString() + ' / 2,000 characters'}
                </p>
                <fieldset
                  className="automation-fresh"
                  onFocus={(event) => event.target.closest('label')?.scrollIntoView({ block: 'nearest' })}
                >
                  <legend>Fresh inputs</legend>
                  <Inputs
                    fields={fields}
                    values={form.inputs}
                    prefix="Fresh "
                    write={(inputs) => patchForm({ inputs })}
                  />
                </fieldset>
                <label>
                  <span>Codex account</span>
                  <select
                    ref={accountSelect}
                    value={form.account}
                    disabled={checking}
                    onChange={(event) => {
                      setReconnection(undefined)
                      patchForm({ account: event.target.value })
                    }}
                  >
                    <option value="">{accountLabel('')}</option>
                    {form.account && !account && (
                      <option value={form.account}>{accountLabel(form.account)}</option>
                    )}
                    {codex
                      .filter(({ id }) => id !== 'default')
                      .map((item) => (
                        <option key={item.id} value={item.id}>
                          {accountLabel(item.id)}
                        </option>
                      ))}
                  </select>
                </label>
                {connection?.disconnected ? (
                  <p role="status">Reconnecting to Relay. Your notes stay in this review.</p>
                ) : (
                  problem &&
                  problem !== 'Checking connection' &&
                  !checking && (
                    <div className="automation-row">
                      <p role="alert">
                        {canReconnect
                          ? accountLabel(form.account) + ' is ' + problem.toLowerCase() + '.'
                          : 'Choose a connected Codex account. ' + problem + '.'}
                        {problem === 'Sign-in changed' && ' Review the sign-in in Settings → Connection.'}
                        {problem === 'Signed out' && ' Sign in to Codex before reconnecting.'}
                      </p>
                      {!accounts?.length && !form.account && !connection && (
                        <button type="button" className="link" onClick={fallback.recheck}>
                          Recheck connection
                        </button>
                      )}
                    </div>
                  )
                )}
                {(canReconnect || checking) && (
                  <div className="automation-row">
                    <p>
                      {accounts?.length ? 'Reconnect checks all configured accounts. ' : ''}
                      Queued work may resume. These inputs stay here until you approve a run.
                    </p>
                    <button
                      ref={reconnectButton}
                      type="button"
                      className="btn"
                      aria-disabled={checking}
                      onClick={reconnect}
                    >
                      {checking ? 'Reconnecting…' : 'Reconnect Codex'}
                    </button>
                  </div>
                )}
                {canReconnect && reconnection === 'checked' && (
                  <p role="status">Couldn’t reconnect. Check Settings → Connection and try again.</p>
                )}
                {reconnection === 'connected' && (
                  <p role="status">Connected. Review your inputs before approving a run.</p>
                )}
                <div className="automation-trigger">
                  <button type="button" className="btn" disabled={!ready} onClick={() => run('once')}>
                    <Play size={15} aria-hidden="true" /> Run once
                  </button>
                </div>
                <div className="automation-trigger">
                  <h3>Weekly schedule</h3>
                  <p>Choose the first run in your local time. Each following week needs fresh inputs.</p>
                  <p className="automation-warning" id={warningId}>
                    <strong>Keep Relay running.</strong> Restarting clears pending inputs, even before the
                    first run. Schedules and results are kept. Supply fresh inputs after restarting.
                  </p>
                  <label>
                    <span>Next run</span>
                    <input
                      type="datetime-local"
                      step={1}
                      value={form.due}
                      onChange={(event) => patchForm({ due: event.target.value })}
                    />
                  </label>
                  {form.due && date === null && <p role="alert">Choose a valid time in the future.</p>}
                  <button
                    type="button"
                    className="btn primary"
                    aria-describedby={warningId}
                    disabled={!ready || date === null}
                    onClick={() => run('schedule')}
                  >
                    <CalendarClock size={15} aria-hidden="true" /> Approve weekly schedule
                  </button>
                </div>
              </fieldset>
            </section>
            <section
              className="automation-section automation-history"
              aria-label="Run history"
              onMouseMoveCapture={(event) => {
                const { clientX: x, clientY: y } = event
                // Layout changes can synthesize mouse movement at the same pixel.
                if (pointer.current?.x === x && pointer.current.y === y) return
                const button = (event.target as Element).closest('button')
                pointer.current = button ? { x, y, button } : undefined
              }}
              onClickCapture={(event) => {
                const prior = pointer.current
                const button = (event.target as Element).closest('button')
                pointer.current = undefined
                if (!event.detail || !button) return
                const { clientX: x, clientY: y } = event
                const report = button.closest('.automation-report')
                if (!prior || prior.x !== x || prior.y !== y || prior.button === button) {
                  // Keep the original target through a second click. A quick
                  // response can replace Pause with Resume or Accept with Undo.
                  if (report || button.closest('.automation-commands')) pointer.current = { x, y, button }
                  return
                }
                event.preventDefault()
                event.stopPropagation()
                setError(
                  report
                    ? 'Report updated. Check the decision before choosing another action.'
                    : 'Run history changed. Check the automation number and select the action again.',
                )
              }}
            >
              <h2 ref={history} tabIndex={-1}>
                <History size={16} aria-hidden="true" /> Run history
              </h2>
              {snapshot.jobs.length ? (
                snapshot.jobs.map((job) => (
                  <JobCard
                    key={job.id}
                    job={job}
                    historyNote={historyNote}
                    label={jobLabel(job.id)}
                    version={version}
                    locked={!!pending}
                    accountLabel={accountLabel(job.plan.account)}
                    connectionProblem={accountIssue(job.plan.account)}
                    supply={supplies[job.id]}
                    write={(inputs) =>
                      setSupplies((previous) => {
                        const saved = previous[job.id]
                        if (saved && saved.generation !== job.generation) return previous
                        return {
                          ...previous,
                          [job.id]: { generation: saved?.generation ?? job.generation, inputs },
                        }
                      })
                    }
                    submit={submit}
                    clear={() =>
                      setSupplies((previous) => {
                        const next = { ...previous }
                        delete next[job.id]
                        return next
                      })
                    }
                    openDraft={(job, run) => requestExit({ job, run })}
                  />
                ))
              ) : (
                <p>No runs or schedules yet.</p>
              )}
            </section>
          </div>
        )}
      </div>
      {exampleId && (
        <SavedExample
          key={exampleId}
          space={space}
          example={selectedExample}
          label={selectedExample && exampleLabel(selectedExample.id, selectedExample.title)}
          close={() => {
            if (!exampleTrigger.current?.isConnected) focusAfterRender.current = learningHeading.current
            showExample(undefined)
          }}
        />
      )}
    </dialog>,
    document.body,
  )
}
