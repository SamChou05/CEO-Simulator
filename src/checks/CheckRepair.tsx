import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Wrench } from 'lucide-react'
import { reviewCheckRepair, type RepairReview } from '../../server/checks/repair.mjs'
import type { DetailProps, Task } from '../types'
import { useIntentKey } from '../useIntentKey'

type Controls = Pick<DetailProps, 'p' | 'act' | 'open'>

function RepairLink({ task, open }: { task: Task; open: DetailProps['open'] }) {
  return (
    <button type="button" className="rd-row" onClick={() => open({ kind: 'task', id: task.id })}>
      <Wrench size={14} />
      <span className="rd-fill">
        Open repair task{' '}
        <bdi className="rd-muted" style={{ display: 'block' }}>
          {task.title}
        </bdi>
      </span>
      <span className="rd-pill" data-status={task.status}>
        {task.status}
      </span>
      <ChevronRight size={14} />
    </button>
  )
}

export function CheckRepair({ task, ...controls }: Controls & { task: Task }) {
  const { p, open } = controls
  const current = reviewCheckRepair(p, task)
  const [review, setReview] = useState<RepairReview>()
  const trigger = useRef<HTMLButtonElement>(null)
  if (review)
    return (
      <RepairForm
        review={review}
        current={current}
        {...controls}
        close={() => {
          setReview(undefined)
          requestAnimationFrame(() => trigger.current?.focus())
        }}
      />
    )
  if (!current) return null
  if (current.prior) return <RepairLink task={current.prior} open={open} />
  return (
    <button type="button" ref={trigger} className="rd-btn rd-mini" onClick={() => setReview(current)}>
      <Wrench size={13} /> Prepare repair
    </button>
  )
}

function RepairForm({
  review,
  current,
  act,
  open,
  p,
  close,
}: Controls & { review: RepairReview; current?: RepairReview; close: () => void }) {
  const { recipient, run, evidence, expectedCheckRepair } = review
  const intent = useIntentKey()
  const lock = useRef(false)
  const editor = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    editor.current?.scrollIntoView({ block: 'start' })
  }, [])
  const [title, setTitle] = useState(
    run.status === 'timedOut' ? 'Fix the timed-out check' : 'Fix the cause of the failed check',
  )
  const [expected, setExpected] = useState('Report the cause, the fix and how to verify it.')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState('')
  const [stale, setStale] = useState(false)
  // Never retarget a draft when the owner, checkout or latest failure changes.
  const same = current?.expectedCheckRepair === expectedCheckRepair && run.cwd === current.run.cwd
  const prior = same ? current.prior : undefined
  if (!stale && (!same || prior)) setStale(true)
  const blocked = stale || pending || !!saved || !title.trim() || !expected.trim()

  async function assign() {
    if (blocked || lock.current) return
    lock.current = true
    setPending(true)
    setError('')
    const fields = {
      worker: recipient.id,
      title: title.trim(),
      expected: expected.trim(),
      review: true,
      evidence,
      expectedCheckRepair,
    }
    try {
      const receipt = await act('task', { ...fields, key: intent.keyFor(fields) })
      if (typeof receipt !== 'string' || !receipt)
        throw new Error('Relay did not confirm the repair assignment.')
      setSaved(receipt)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not confirm the repair assignment.')
    } finally {
      setPending(false)
      lock.current = false
    }
  }

  if (saved && prior?.id === saved) return <RepairLink task={prior} open={open} />
  if (saved)
    return (
      <div className="rd-stack rd-tight">
        <p role="status">
          Repair assigned for <bdi>{run.name}</bdi>. Check Tasks for the latest status.
        </p>
        {!same && (
          <button type="button" className="rd-link" onClick={close}>
            Close receipt
          </button>
        )}
      </div>
    )
  return (
    <form
      ref={editor}
      className="rd-stack tc-repair"
      aria-label="Repair assignment"
      aria-busy={pending}
      onChange={() => setError('')}
      onSubmit={(e) => {
        e.preventDefault()
        void assign()
      }}
    >
      <div className="rd-inline rd-space rd-wrap">
        <strong>Review repair</strong>
        <button type="button" className="rd-link" disabled={pending} onClick={close}>
          Close draft
        </button>
      </div>
      {stale && (
        <p className="rd-warn" role="alert">
          {prior
            ? 'This check already has a repair.'
            : 'The request changed. Close this draft and review the latest check.'}
        </p>
      )}
      {prior && <RepairLink task={prior} open={open} />}
      <dl className="tc-scope">
        <dt>Assign to</dt>
        <dd>
          <bdi>{recipient.name}</bdi> · <bdi>{recipient.role}</bdi>
          <code>{recipient.id}</code>
        </dd>
        <dt>Checkout</dt>
        <dd>
          <code>{run.cwd}</code>
        </dd>
        <dt>Failure</dt>
        <dd>
          <bdi>{run.name}</bdi> ·{' '}
          {run.status === 'timedOut'
            ? 'Timed out'
            : run.code != null
              ? 'Exit ' + run.code
              : run.signal || 'Failed'}
        </dd>
        <dt>Run</dt>
        <dd>{new Date(run.startedAt).toLocaleString()}</dd>
        <dt>Revision</dt>
        <dd>
          <bdi>{run.branch}</bdi> · {run.revision.slice(0, 8)}
        </dd>
      </dl>
      <details className="rd-output">
        <summary className="rd-inline">
          <ChevronRight size={13} aria-hidden />
          Check reference · Untrusted
        </summary>
        <code>{evidence.text}</code>
      </details>
      <label className="rd-field">
        Repair goal
        <textarea
          autoFocus
          required
          rows={2}
          readOnly={stale || pending}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <label className="rd-field">
        Expected result
        <textarea
          required
          rows={2}
          readOnly={stale || pending}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
        />
      </label>
      {!stale && (
        <p className="rd-muted">
          You review the result. Automatic delegation is off. Run the check again after the fix. The original
          task still needs a fresh pass.
        </p>
      )}
      {!stale && (p.paused || recipient.queuePaused) && (
        <p className="rd-muted">The queue is paused. This repair will wait.</p>
      )}
      {error && !stale && (
        <p role="alert" className="rd-warn">
          {error}
        </p>
      )}
      <button type="submit" className="rd-primary" disabled={blocked}>
        {pending ? 'Assigning…' : error ? 'Retry assignment' : 'Assign repair'}
      </button>
    </form>
  )
}
