import { useId, useLayoutEffect, useRef, useState } from 'react'
import type { MissionProject } from '../missions/plan'
import type { Action, Task } from '../types'
import type { UsageSnapshot } from './Usage'
import './RootCeiling.css'

type Props = {
  p: MissionProject
  usage: UsageSnapshot
  task: Task
  act: Action
  close: () => void
}

const describe = (n: number) => (n ? n.toLocaleString() : 'No ceiling')
const reached = (used: number, limit: number) => limit > 0 && used >= limit

function effect(limit: number, proposed: number, total: number) {
  if (proposed === limit) return 'Already current.'
  if (proposed === 0) return ''
  const left = proposed - total
  if (left <= 0) return 'Further starts would be held.'
  return left.toLocaleString() + (left === 1 ? ' start left' : ' starts left') + ' under this ceiling.'
}

function target({ p, usage, task }: Props) {
  const root = 'task:' + task.id
  const ledger = usage.roots.find((r) => r.root === root)
  const worker = p.workers.find((w) => w.id === task.worker)
  const owner =
    worker && !p.workers.some((w) => w.id !== worker.id && w.name === worker.name) ? worker.name : task.worker
  const request = {
    root,
    expectedRevision: usage.limitRevision,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedWorker: task.worker,
    total: ledger?.total ?? 0,
    turnLimit: usage.ceilings?.[root] ?? 0,
  }
  return { request, owner, title: task.title, ledger, key: JSON.stringify([p.id, request]) }
}

export function RootCeiling(props: Props) {
  const { task, act, close, p, usage } = props
  const current = target(props)
  const { request, ledger } = current
  const { total, turnLimit, expectedRevision } = request
  // Pin the displayed snapshot through confirmation, even if edits restore
  // the same limit. A newer snapshot requires a fresh review.
  const [base, setBase] = useState(current)
  const [text, change] = useState(turnLimit ? String(turnLimit) : '')
  const [proposal, review] = useState<number>()
  const [saved, acknowledge] = useState<number>()
  const [error, fail] = useState('')
  const [saving, setSaving] = useState(false)
  const submitting = useRef(false)
  const focus = useRef<HTMLParagraphElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const hint = useId()
  const stale = base.key !== current.key
  const available =
    !!request.expectedAssignmentVersion &&
    !!task.worker &&
    !task.parent &&
    expectedRevision != null &&
    Number.isSafeInteger(expectedRevision) &&
    expectedRevision >= 0
  const valid = /^\d+$/.test(text) && Number(text) > 0 && Number(text) <= 1_000_000
  const editing = proposal === undefined
  const confirmLabel = proposal ? 'Confirm ceiling' : 'Confirm removal'
  const phase =
    saved != null ? 'saved' : !available ? 'unavailable' : editing ? 'edit' : stale ? 'stale' : 'review'

  useLayoutEffect(() => {
    if (phase === 'edit') {
      input.current?.focus()
      input.current?.select()
    } else if (
      document.activeElement === document.body ||
      focus.current?.closest('form')?.contains(document.activeElement)
    ) {
      focus.current?.focus()
    }
  }, [phase])

  function prepare(value?: number) {
    setBase(current)
    review(value)
    fail('')
  }

  async function confirm() {
    if (!available || stale || editing || proposal === turnLimit || submitting.current) return
    submitting.current = true
    setSaving(true)
    fail('')
    try {
      const result = await act('usageCeiling', { ...base.request, nextLimit: proposal })
      if (result !== expectedRevision + 1) throw new Error('Save unconfirmed. Review the latest ceiling.')
      acknowledge(result)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save this ceiling.')
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  const mission = p.missions?.find((m) => m.turnLimit && m.steps.some((s) => s.task === task.id))
  const budget = mission && usage.missions?.find((m) => m.id === mission.id)
  const missionFull = budget && reached(budget.total, budget.turnLimit)
  const taskFull = reached(ledger?.turns ?? 0, usage.limits.turns)
  const peerFull = reached(ledger?.peer ?? 0, usage.limits.peer)
  const release =
    turnLimit > 0 && (proposal === 0 || (proposal != null && proposal > Math.max(total, turnLimit)))
  const warning = [
    missionFull && 'Mission limit reached.',
    taskFull && 'Project task limit reached.',
    peerFull && 'Peer limit reached for automatic messages.',
    p.paused
      ? 'Project paused.'
      : release && !missionFull && !taskFull && 'Eligible work may start immediately.',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <form
      className="usage-ceiling"
      aria-label="Assignment ceiling"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
        event.preventDefault()
        if (saving) return
        if (editing || saved != null || !available) close()
        else prepare()
      }}
      onSubmit={(event) => {
        event.preventDefault()
        if (available && editing && valid && Number(text) !== turnLimit) prepare(Number(text))
      }}
    >
      <div>
        <strong>{task.title}</strong>
        <p>
          {current.owner} · Task {task.id}
        </p>
      </div>
      {saved != null ? (
        <p ref={focus} tabIndex={-1} role="status">
          {proposal ? 'Ceiling saved' : 'Ceiling removed'}
          {expectedRevision != null && saved > expectedRevision
            ? ' · Updating usage…'
            : turnLimit !== proposal
              ? ' · Changed since your save'
              : ' · ' + describe(turnLimit)}
        </p>
      ) : !available ? (
        <p ref={focus} tabIndex={-1} role="alert">
          This assignment cannot be verified. Refresh to review it.
        </p>
      ) : (
        <>
          <p id={hint}>
            {total.toLocaleString()} lifetime {total === 1 ? 'start' : 'starts'} ·{' '}
            {turnLimit ? 'Ceiling ' + describe(turnLimit) : 'No ceiling'}. Includes retries, delegated work,
            peer turns and unconfirmed starts. Renewing a budget keeps this total.
          </p>
          {stale && !saving && (
            <p ref={editing ? undefined : focus} tabIndex={-1} role="alert">
              The assignment, budget or count changed. Review the latest details.
              {base.title !== current.title && ' Previous title · ' + base.title + '.'}
              {base.request.expectedWorker !== task.worker && ' Previous owner · ' + base.owner + '.'}
              {base.request.turnLimit !== turnLimit &&
                ' Previous ceiling · ' + describe(base.request.turnLimit) + '.'}
              {base.request.total !== total &&
                ' Previous starts · ' + base.request.total.toLocaleString() + '.'}
            </p>
          )}
          {editing ? (
            <>
              <label>
                Lifetime turn ceiling
                <input
                  ref={input}
                  type="text"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="1–1,000,000"
                  aria-invalid={!!text && !valid}
                  aria-describedby={hint}
                  value={text}
                  onChange={(e) => {
                    change(e.target.value)
                    fail('')
                  }}
                />
              </label>
              {text && !valid && <p role="alert">Enter a whole number from 1 to 1,000,000.</p>}
            </>
          ) : (
            <>
              <p className="ceiling-review" ref={stale ? undefined : focus} tabIndex={-1}>
                Ceiling · {describe(turnLimit)} → {describe(proposal)}. {effect(turnLimit, proposal, total)}
              </p>
              <p>Running turns can finish. Project, peer and mission limits still apply. {warning}</p>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="ceiling-actions">
        {saved == null && available && editing && (
          <>
            <button className="btn primary" disabled={!valid || Number(text) === turnLimit}>
              {stale ? 'Review latest' : 'Review ceiling'}
            </button>
            {turnLimit > 0 && (
              <button type="button" className="btn" onClick={() => prepare(0)}>
                Remove ceiling
              </button>
            )}
          </>
        )}
        {saved == null && available && !editing && (
          <>
            <button
              type="button"
              className="btn primary"
              disabled={saving || (!stale && proposal === turnLimit)}
              onClick={() => (stale ? prepare(proposal) : void confirm())}
            >
              {saving ? 'Saving…' : stale ? 'Review latest' : confirmLabel}
            </button>
            <button type="button" className="btn" disabled={saving} onClick={() => prepare()}>
              Edit
            </button>
          </>
        )}
        <button type="button" className="btn" disabled={saving} onClick={close}>
          {saved == null ? 'Cancel' : 'Done'}
        </button>
      </div>
    </form>
  )
}
