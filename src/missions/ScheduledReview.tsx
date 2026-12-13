import { loginChange } from '../work/loginChange.mjs'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarClock, ChevronLeft, X } from 'lucide-react'
import type { ScheduleReview } from '../../server/missions/schedules.mjs'
import { resolveCalendar } from '../../server/missions/calendar.mjs'
import { unique } from '../records'
import type { DetailProps, Worker } from '../types'
import { accountMismatch, missionRestriction } from './capacityPreview.mjs'
import type { View } from './Flow'
import { launchConflict } from './OwnerReview'
import type { MissionProject, Plan } from './plan'
import { resolveScheduleSource, type ScheduleSource } from './scheduleSource'
import { covers, owners, readScheduledPlan, scheduledPlan, scheduledSlot } from './scheduledDraft'
import { useMissionDraft } from './useMissionDraft'
import { useMissionText } from './useMissionText'
import './scheduledReview.css'

export type PlannerSession = {
  slot: string
  display: { view: View; change: (value: View) => void }
  editingJson: boolean
  setEditingJson: (value: boolean) => void
  review: (plan: Plan) => void
  reset: () => Plan
  back: () => void
}
type Confirmation = { review: ScheduleReview; plan?: Plan; workers: string; text: string }
type Props = DetailProps & { p: MissionProject; children: (session: PlannerSession) => ReactNode }

function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function StageSettings({ p, worker, snapshot }: Pick<DetailProps, 'p' | 'snapshot'> & { worker: Worker }) {
  const { accountId: id = 'default' } = worker
  const accounts = snapshot?.accounts ?? []
  const account = unique(accounts, id)
  // The host connection is only authoritative for a single default account.
  const connection = id === 'default' && !accounts.length ? snapshot : account
  const name = account?.name || (id === 'default' ? 'Default' : id || 'unknown')
  const ambiguous = accounts.some((a) => a.id !== id && a.name === name)
  const stale = p.activityStale ? 'Stale snapshot' : p.storageHold ? 'Storage hold' : undefined
  const mismatch = accountMismatch(worker, account)
  if (mismatch) return <div className="ms-caution">{stale || mismatch}</div>
  let warning = stale
  if (!stale) {
    if (snapshot && !connection) warning = 'Account unavailable'
    else if (connection?.accountChanged === true) warning = loginChange.label
    else if (connection?.online === false) warning = 'Offline'
    else if (connection?.signedIn === false) warning = 'Signed out'
    else if (!connection?.online || !connection.signedIn) warning = 'Connection unknown'
    else warning = missionRestriction(worker)
  }

  // Only show the server's projection. A running turn may predate a policy change.
  const { model, effort } = worker.nextSettings ?? {}
  return (
    <div className="ms-muted">
      Account{' '}
      <bdi>
        {name}
        {ambiguous && ' (' + id + ')'}
      </bdi>{' '}
      · {warning ? <span className="ms-caution">{warning}</span> : 'Signed in'} ·{' '}
      <bdi>{model || 'Model unknown'}</bdi> ·{' '}
      <bdi>{effort ? effort + ' reasoning' : 'Reasoning unknown'}</bdi>
      {worker.effortHold && (
        <div className="ms-caution">
          <strong>{stale ? 'Last reported effort hold' : 'Effort policy hold'}</strong> · {worker.effortHold}
        </div>
      )}
    </div>
  )
}

export function ScheduledReview({ p, panel, open, close, act, foreground, snapshot, children }: Props) {
  const matches = p.missionSchedules?.filter((s) => s.id === panel.id) ?? []
  const current = !p.demo && matches.length === 1 ? matches[0] : undefined
  const [revision] = useState(panel.scheduleRevision ?? current?.revision)
  const schedule =
    current?.revision === revision && current?.state === 'active' && current.next ? current : undefined
  const winner = p.missions?.find((m) => m.schedule?.id === panel.id && m.schedule?.revision === revision)
  const slot = scheduledSlot(p.id, panel.id ?? '', revision ?? 0)
  const draft = useMissionDraft(slot)
  const key = 'relay:missions:templates:' + p.id
  const store = useMissionText(key)
  const [resolved, setResolved] = useState<{ raw: string; source: ScheduleSource }>()
  const [view, change] = useState<View>('graph')
  const [editingJson, setEditingJson] = useState(false)
  const [editing, setEditing] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const [uncertain, setUncertain] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [settled, setSettled] = useState('')
  const [discarding, setDiscarding] = useState<string>()
  const submitting = useRef(false)
  const root = useRef<HTMLDivElement>(null)
  const source = resolved?.raw === store.text && !store.temporary ? resolved.source : undefined
  const template = source?.status === 'ready' ? source.template : undefined
  const due = schedule?.next && schedule.next.instant <= Date.now()
  const preview = readScheduledPlan(draft.text)
  const winnerId = winner?.id ?? (settled && settled !== 'skip' ? settled : undefined)
  const active = !!due && !winnerId && !settled
  const managing = () => open({ kind: 'missions', tab: 'schedules', id: current?.id })
  const previous = p.missions?.find(
    (m) =>
      m.schedule?.id === panel.id &&
      m.steps.some((step) =>
        p.tasks.some((t) => t.id === step.task && !['cancelled', 'completed'].includes(t.status)),
      ),
  )
  useEffect(() => {
    if (!schedule || store.temporary) return
    let valid = true
    void resolveScheduleSource(p.id, store.text, schedule.templateId, schedule.fingerprint).then((result) => {
      if (valid) setResolved({ raw: store.text, source: result })
    })
    return () => {
      valid = false
    }
  }, [p.id, schedule?.templateId, schedule?.fingerprint, store.text, store.temporary])

  // An approval must never migrate to a different local edit or recipient.
  const stale =
    !!confirmation &&
    (draft.text !== confirmation.text ||
      (confirmation.plan && !template) ||
      confirmation.workers !== JSON.stringify(owners(p, confirmation.plan)))
  useLayoutEffect(() => {
    if (stale) {
      setConfirmation(undefined)
      setError('The workflow or an agent changed. Review it again.')
    }
  }, [stale])
  useLayoutEffect(() => {
    if (foreground !== false) root.current?.querySelector<HTMLElement>('[data-review-heading]')?.focus()
  }, [!!confirmation, editing, active])

  function edit() {
    if (!template || !active || !draft.current() || read(key) !== store.text) return
    if (!draft.text && !draft.setText(JSON.stringify(scheduledPlan(template)))) return
    setError('')
    setEditing(true)
  }
  function back() {
    setConfirmation(undefined)
    setEditingJson(false)
    setError('')
    setEditing(false)
  }
  async function review(plan?: Plan) {
    if (!active || !schedule || submitting.current || !draft.current() || foreground === false) return
    const workers = owners(p, plan)
    if (!workers) return setError('Refresh the workspace and check each assigned agent before launching.')
    if (plan && (!template || plan.missionId !== preview?.missionId || read(key) !== store.text))
      return setError('The saved workflow changed. Return to the review and check its source.')
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const value: ScheduleReview = await act('reviewMissionSchedule', {
        id: schedule.id,
        expectedRevision: schedule.revision,
        workers,
      })
      if (!covers(value, schedule) || !draft.current() || (plan && read(key) !== store.text))
        throw new Error('The schedule or draft changed. Review the latest version.')
      setConfirmation({ review: value, plan, workers: JSON.stringify(workers), text: draft.text })
      setEditing(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not check this review.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }
  const approval = confirmation?.review
  const plan = confirmation?.plan
  const conflict =
    plan &&
    !stale &&
    launchConflict(
      p,
      plan.steps.map((step) => ({ owner: unique(p.workers, step.worker) })),
      snapshot,
    )
  const request = plan && {
    missionId: plan.missionId,
    goal: plan.goal,
    steps: plan.steps,
    ...(plan.turnLimit && { turnLimit: plan.turnLimit }),
    schedule: approval,
  }
  // The receipt covers the schedule approval as well as the plan. Only
  // an identical, previously submitted launch can retry through a hold.
  const retry = !!conflict && !!uncertain && uncertain === JSON.stringify(request)
  const blocked = !!conflict && !retry

  async function settle() {
    if (
      !confirmation ||
      !active ||
      !schedule ||
      submitting.current ||
      stale ||
      blocked ||
      foreground === false
    )
      return
    const { review } = confirmation
    let submitted: string | undefined
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      const latest = resolveCalendar(schedule.rule, Date.now(), schedule.through).due
      if (!covers(review, schedule) || latest?.date !== review.through || !draft.current())
        throw new Error('The due dates or draft changed. Check the current review before confirming.')
      if (plan && (!template || store.temporary || read(key) !== store.text || !store.current()))
        throw new Error('The saved workflow changed. Check the template before launching.')
      if (request) submitted = JSON.stringify(request)
      const result = request
        ? await act('launchScheduledMission', request)
        : await act('skipMissionSchedule', { schedule: review })
      if (result !== (plan?.missionId ?? schedule.id))
        throw new Error('The receipt could not be confirmed. Refresh before retrying.')
      if (plan && draft.current()) draft.setText('')
      setSettled(plan?.missionId ?? 'skip')
      setConfirmation(undefined)
    } catch (e) {
      if (submitted) setUncertain((e as { rejected?: boolean } | null)?.rejected ? undefined : submitted)
      setConfirmation(undefined)
      setError(e instanceof Error ? e.message : 'Check the schedule before retrying.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const busyPlan = editing && template && active && !confirmation
  const showHeader = !busyPlan || !editingJson
  const range =
    approval &&
    (approval.first === approval.through ? approval.first : approval.first + ' through ' + approval.through)
  const held = !active && draft.text && winnerId !== preview?.missionId
  return (
    <div className="missions" ref={root}>
      {showHeader && (
        <div className="ms-row ms-head">
          <span className="ms-symbol">
            <CalendarClock size={18} />
          </span>
          <div className="ms-fill">
            <h2 tabIndex={-1} data-review-heading>
              Scheduled review
            </h2>
            <p className="ms-muted ms-truncate">
              {p.name}
              {template && ' · ' + template.name}
            </p>
          </div>
          {busyPlan && (
            <button type="button" className="btn" onClick={back} disabled={busy}>
              <ChevronLeft size={14} /> Back to summary
            </button>
          )}
          <button type="button" className="icon-btn" onClick={close} aria-label="Close">
            <X size={18} />
          </button>
        </div>
      )}
      {error && (
        <p className="ms-danger ms-schedule-error" role="alert">
          {error}
        </p>
      )}
      {busyPlan ? (
        <div className="ms-plan" inert={busy}>
          {children({
            slot,
            display: { view, change },
            editingJson,
            setEditingJson,
            review,
            back,
            reset: () => scheduledPlan(template),
          })}
        </div>
      ) : (
        <div className="ms-scheduled-review" aria-busy={busy}>
          {!active ? (
            <>
              <h3>
                {winnerId
                  ? 'Mission launched'
                  : settled === 'skip'
                    ? 'Review skipped'
                    : 'This review is no longer available'}
              </h3>
              {winnerId ? (
                <>
                  {winner && <p>{winner.goal}</p>}
                  <button className="btn primary" onClick={() => open({ kind: 'missions', id: winnerId })}>
                    Open mission
                  </button>
                </>
              ) : (
                <p className="ms-muted">
                  {settled === 'skip'
                    ? 'No work was started.'
                    : 'The schedule may have changed or another tab resolved this review.'}
                </p>
              )}
              {held && (
                <details>
                  <summary>Your separate draft</summary>
                  <p className="ms-muted">
                    These edits were not submitted. Copy the text to keep it for another plan.
                  </p>
                  <textarea aria-label="Unsubmitted draft" value={draft.text} readOnly />
                </details>
              )}
              {!p.demo && (
                <button className="btn" onClick={managing}>
                  Manage schedules
                </button>
              )}
            </>
          ) : approval && !stale ? (
            <>
              <h3>{plan ? 'Launch this mission once?' : 'Skip this review?'}</h3>
              <p className="ms-muted">
                {range} · {schedule.rule.time} · {schedule.rule.timeZone}
              </p>
              {plan ? (
                <>
                  <p className="ms-schedule-goal">{plan.goal}</p>
                  <ol>
                    {plan.steps.map((step) => {
                      const w = p.workers.find((worker) => worker.id === step.worker)!
                      return (
                        <li key={step.id}>
                          <strong>{step.title}</strong>
                          <div className="ms-muted">
                            {[
                              w.name,
                              w.lead && 'Team lead',
                              w.cwd || p.cwd,
                              w.queuePaused && 'Queue paused',
                              step.review && 'Review required',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                          <StageSettings p={p} worker={w} snapshot={snapshot} />
                        </li>
                      )
                    })}
                  </ol>
                  <p>
                    {plan.turnLimit
                      ? `Up to ${plan.turnLimit} ${plan.turnLimit === 1 ? 'turn' : 'turns'} for this mission.`
                      : 'No mission turn limit.'}{' '}
                    Project limits still apply.
                  </p>
                  <p className="ms-muted">
                    Approval covers these dates only. Launch queues the stages. Pauses, capacity limits,
                    connection issues and policy holds can delay work.
                  </p>
                </>
              ) : (
                <p>These dates will be marked skipped. No work will start.</p>
              )}
              {conflict && (
                <p className="ms-danger" role="alert">
                  New launch blocked · Stage {conflict.stage} · <bdi>{conflict.name}</bdi> · {conflict.reason}
                  . Go back to change the owner or review the account in{' '}
                  <button
                    className="ms-link"
                    disabled={busy}
                    onClick={() => open({ kind: 'settings', tab: 'account' })}
                  >
                    Connection settings
                  </button>
                  .
                </p>
              )}
              <div className="ms-row ms-wrap">
                <button
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    setError('')
                    setConfirmation(undefined)
                    setEditing(!!plan)
                  }}
                >
                  {plan ? 'Back to plan' : 'Cancel'}
                </button>
                <button
                  key={retry ? 'retry' : 'settle'}
                  className="btn primary"
                  disabled={busy || blocked}
                  onClick={settle}
                >
                  {busy ? 'Saving…' : retry ? 'Retry same launch' : plan ? 'Launch once' : 'Confirm skip'}
                </button>
              </div>
            </>
          ) : (
            <>
              <h3>{template?.name || 'Review scheduled workflow'}</h3>
              <p className="ms-muted">
                Due {schedule.next!.date} · {schedule.rule.time} · {schedule.rule.timeZone}
              </p>
              <p>One decision covers any missed dates. Later reviews will still need your approval.</p>
              {previous && (
                <button className="ms-link" onClick={() => open({ kind: 'missions', id: previous.id })}>
                  Previous run unfinished · {previous.goal}
                </button>
              )}
              {!template ? (
                <p role="status" className="ms-caution">
                  {!source && !store.temporary
                    ? 'Checking this browser’s saved workflow…'
                    : 'The saved workflow changed or is unavailable in this browser. Relink it before launching.'}
                </p>
              ) : draft.text && !preview ? (
                <p role="alert" className="ms-danger">
                  The saved draft could not be read. Copy it before starting over.
                </p>
              ) : (
                <>
                  <p>{preview?.goal || template.goal}</p>
                  <p className="ms-muted">
                    {preview ? 'Saved review draft' : 'Editable copy'} · {(preview || template).steps.length}{' '}
                    {(preview || template).steps.length === 1 ? 'stage' : 'stages'}
                  </p>
                </>
              )}
              {draft.text && (!preview || !template) && (
                <textarea aria-label="Saved draft" readOnly value={draft.text} />
              )}
              <div className="ms-row ms-wrap">
                {template &&
                  (draft.text && !preview ? (
                    discarding === draft.text ? (
                      <>
                        <button className="btn" disabled={busy} onClick={() => setDiscarding(undefined)}>
                          Keep draft
                        </button>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => {
                            draft.setText('')
                            setDiscarding(undefined)
                          }}
                        >
                          Confirm deletion
                        </button>
                      </>
                    ) : (
                      <button className="btn" disabled={busy} onClick={() => setDiscarding(draft.text)}>
                        Clear unreadable draft
                      </button>
                    )
                  ) : (
                    <button className="btn primary" disabled={busy} onClick={edit}>
                      Review plan
                    </button>
                  ))}
                <button className="btn" disabled={busy} onClick={() => review()}>
                  Skip review
                </button>
                <button className="ms-link" disabled={busy} onClick={managing}>
                  Manage schedule
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
