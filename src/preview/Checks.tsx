import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Check, ClipboardList, Pencil, RotateCw, Trash2, X } from 'lucide-react'
import type { DetailProps, Project, Worker } from '../types'
import {
  earlierTasks,
  recordedRun,
  resolveRetest,
  taskReceiptState,
  unique,
  type TaskReceipt,
} from './taskReceipt'
import { checkLimit, taskLinks, type ReproCheck, type useReproChecks } from './repro'
import { Comparison, ScreenshotPicker, useSelection } from './Screenshots'
import { actionKey } from './linkedRetests'
import { agentLabel } from '../agentLabel'
import { ShelfFilters, ShelfFix, shelfRows, type ShelfFilter, type ShelfRow } from './RetestShelf'
import { sameCheck, useCheckActions } from './useCheckActions'
import './checks.css'

export type CheckView =
  | { kind: 'checks'; reveal?: string }
  | {
      kind: 'create' | 'edit' | 'confirm' | 'retest'
      check: ReproCheck
      receipt?: TaskReceipt
      expired?: string
    }

type Props = Pick<DetailProps, 'p' | 'open'> & {
  store: ReturnType<typeof useReproChecks>
  url: string
  loaded: boolean
  view: CheckView
  show: (view: CheckView) => void
  cancel: () => void
  start: (check: ReproCheck) => void
}

export function staleCheck(view: Exclude<CheckView, { kind: 'checks' }>, checks: ReproCheck[]) {
  if (view.kind === 'create') return checks.length >= checkLimit
  return !sameCheck(
    checks.find((item) => item.id === view.check.id),
    view.check,
  )
}

function Target({ check }: { check: ReproCheck }) {
  const { url, viewport, rect } = check.annotation
  return (
    <div className="pv-target">
      <bdi>{url}</bdi>
      <span>
        {viewport.name} · {viewport.width} × {viewport.height} px
      </span>
      <span>
        Area {rect.width} × {rect.height} at ({rect.x}, {rect.y})
      </span>
    </div>
  )
}

function RetestTarget({ p, receipt, recorded }: { p: Project; receipt?: TaskReceipt; recorded?: boolean }) {
  if (!receipt) return recorded ? null : <p>Relay can’t identify the serving revision from the URL.</p>
  const worker = unique(p.workers, receipt.worker)
  const task = unique(p.tasks, receipt.task)
  // An edited assignment may now have a completely different title.
  const title = task?.assignmentVersion === receipt.assignmentVersion ? task.title : 'Task ' + receipt.task
  return (
    <div className="pv-target">
      <strong>
        {recorded ? 'Recorded run' : 'Retest target'} · {title}
      </strong>
      <span>
        {agentLabel(p.workers, worker) || receipt.worker} · Turn {receipt.turn}
      </span>
      {receipt.cwd && <bdi>{receipt.cwd}</bdi>}
      {receipt.branch && (
        <span>
          Recorded branch <bdi>{receipt.branch}</bdi>
        </span>
      )}
      {receipt.revision && (
        <span>
          Recorded revision {receipt.revision.slice(0, 12)}
          {receipt.dirty && ' · Local edits'}
        </span>
      )}
      <span>
        {recorded
          ? 'The serving revision was not verified.'
          : 'Check the running build yourself. Relay can’t identify the serving revision from the URL.'}
      </span>
    </div>
  )
}

function RetestScope({ p, check, receipt }: { p: Project; check: ReproCheck; receipt?: TaskReceipt }) {
  const conflict = !receipt && check.taskId && resolveRetest(p, check)?.conflict
  return (
    <>
      <RetestTarget p={p} receipt={receipt} />
      {check.taskId && !receipt && (
        <p role="status">
          {conflict || 'This retest has no verified completed turn.'} The manual result will stay with the
          check only.
        </p>
      )}
    </>
  )
}

function priorReason(p: Project, check: ReproCheck) {
  const run = recordedRun(p, check)
  if (!run) return 'This result has no verified task run.'
  if (resolveRetest(p, check, run)?.conflict) return 'Checkout details differ from the recorded run.'
  return run.review
    ? 'This result no longer matches the task or its review.'
    : 'This result belongs to an earlier run.'
}

function Instructions({ p, check }: { p: Project; check: ReproCheck }) {
  const prior = check.result && taskReceiptState(p, check, check.result.receipt) === 'historical'
  return (
    <dl className="pv-instructions">
      {check.steps && (
        <>
          <dt>Annotation note</dt>
          <dd>{check.annotation.note}</dd>
        </>
      )}
      <dt>Steps to reproduce</dt>
      <dd>{check.steps ?? check.annotation.note}</dd>
      <dt>Expected result</dt>
      <dd>{check.expected}</dd>
      <dt>Original result</dt>
      <dd>{check.actual}</dd>
      {check.result && (
        <>
          <dt>
            {prior ? 'Previous manual result' : 'Last retest'} · {new Date(check.result.at).toLocaleString()}
          </dt>
          <dd>
            {check.result.status === 'pass' ? 'Passed' : 'Failed'}
            {check.result.actual && ' · ' + check.result.actual}
          </dd>
          {prior && <dd>{priorReason(p, check)}</dd>}
        </>
      )}
    </dl>
  )
}

type FormProps = {
  check: ReproCheck
  p: Project
  expired?: string
  cancel: () => void
  save: (check: ReproCheck, image?: Blob) => void
}

function Expired({
  reason,
  cancel,
  notes,
  image,
}: {
  reason: string
  cancel: () => void
  notes?: string
  image?: Blob
}) {
  const reasonId = useId()
  return (
    <div className="pv-editor">
      <p role="status" id={reasonId}>
        {reason}
      </p>
      {notes && (
        <>
          <label>
            Unsaved notes
            <textarea autoFocus aria-describedby={reasonId} readOnly rows={5} value={notes} />
          </label>
          <p>Copy this text before going back.</p>
        </>
      )}
      {image && <p>Your screenshot was not saved. Reattach it after reviewing the check.</p>}
      <button
        className="btn"
        autoFocus={!notes}
        aria-describedby={notes ? undefined : reasonId}
        onClick={cancel}
      >
        Back to checks
      </button>
    </div>
  )
}

function CheckEditor({ check, cancel, save, agents, p, expired }: FormProps & { agents: Worker[] }) {
  const initialSteps = check.steps ?? check.annotation.note
  const [steps, setSteps] = useState(initialSteps)
  const [keepNote, setKeepNote] = useState(true)
  const distinct = !steps.includes(check.annotation.note.trim())
  const selection = useSelection()
  const [removeLatest, setRemoveLatest] = useState(false)
  const [expected, setExpected] = useState(check.expected)
  const [actual, setActual] = useState(check.actual)
  const [initialWorker] = useState(() =>
    check.taskId ? (unique(p.tasks, check.taskId)?.worker ?? '') : check.worker,
  )
  const [worker, setWorker] = useState(initialWorker)
  const changed =
    steps.trim() !== initialSteps || expected.trim() !== check.expected || actual.trim() !== check.actual
  const resetLinks = changed || (distinct && !keepNote)
  const before = changed || selection.removed ? undefined : check.before
  if (expired)
    return (
      <Expired
        reason={expired}
        cancel={cancel}
        image={selection.image}
        notes={`Steps to reproduce\n${steps}\n\nExpected result\n${expected}\n\nActual result\n${actual}`}
      />
    )
  return (
    <form
      className="pv-editor"
      onSubmit={(e) => {
        e.preventDefault()
        if (selection.busy) return
        const separate = distinct && keepNote
        save(
          {
            ...check,
            annotation: separate ? check.annotation : { ...check.annotation, note: steps.trim() },
            steps: separate ? steps.trim() : undefined,
            expected: expected.trim(),
            actual: actual.trim(),
            worker: !resetLinks && worker === initialWorker ? check.worker : worker,
            before,
            result: changed
              ? undefined
              : removeLatest && check.result
                ? { ...check.result, image: undefined }
                : check.result,
            ...(resetLinks
              ? { taskId: undefined, earlierTaskIds: undefined }
              : worker !== initialWorker
                ? taskLinks(check)
                : {}),
          },
          selection.image,
        )
      }}
    >
      <h3>{check.annotation.label}</h3>
      <Target check={check} />
      <label>
        Steps to reproduce
        <textarea
          required
          rows={3}
          maxLength={4000}
          value={steps}
          onChange={(e) => setSteps(e.target.value)}
        />
      </label>
      {distinct && (
        <div className="pv-original">
          <label>
            <input type="checkbox" checked={keepNote} onChange={(e) => setKeepNote(e.target.checked)} />
            Include original note in feedback
          </label>
          <p>{check.annotation.note}</p>
        </div>
      )}
      <label>
        Expected result
        <textarea
          autoFocus
          required
          rows={2}
          maxLength={2000}
          value={expected}
          onChange={(e) => setExpected(e.target.value)}
        />
      </label>
      <label>
        Actual result
        <textarea
          required
          rows={2}
          maxLength={2000}
          value={actual}
          onChange={(e) => setActual(e.target.value)}
        />
      </label>
      <label>
        Assign to
        <select value={worker} onChange={(e) => setWorker(e.target.value)}>
          {worker && !agents.some((a) => a.id === worker) && (
            <option disabled value={worker}>
              Agent unavailable
            </option>
          )}
          <option value="">Unassigned</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {agentLabel(p.workers, a)}
              {a.branch && ' · ' + a.branch}
            </option>
          ))}
        </select>
      </label>
      {changed && (check.before || check.result) && (
        <p role="status">Changing the steps or results clears previous screenshots and the last retest.</p>
      )}
      {resetLinks && (check.taskId || !!check.earlierTaskIds?.length) && (
        <p role="status">Changing the reproduction clears its feedback links.</p>
      )}
      {check.taskId && worker !== initialWorker && !resetLinks && (
        <p role="status">
          Changing the recipient moves the linked task to earlier feedback. Its assignment stays unchanged.
        </p>
      )}
      <ScreenshotPicker project={p.id} check={check} selection={selection} before={before} />
      {!changed && check.result?.image && (
        <div className="pv-original">
          <label>
            <input
              type="checkbox"
              checked={removeLatest}
              onChange={(e) => setRemoveLatest(e.target.checked)}
            />
            Remove latest retest screenshot
          </label>
        </div>
      )}
      <p>Saved in this browser with the full URL. Leave out secrets.</p>
      <div className="pv-row">
        <button type="button" className="btn" onClick={cancel}>
          Cancel
        </button>
        <button
          className="btn primary"
          disabled={selection.busy || !steps.trim() || !expected.trim() || !actual.trim()}
        >
          Save check
        </button>
      </div>
    </form>
  )
}

function Retest({
  check,
  cancel,
  save,
  p,
  loaded,
  receipt,
  expired,
}: FormProps & { loaded: boolean; receipt?: TaskReceipt }) {
  const [actual, setActual] = useState('')
  const selection = useSelection()
  if (expired) return <Expired reason={expired} cancel={cancel} notes={actual} image={selection.image} />
  function record(status: 'pass' | 'fail') {
    if (status === 'pass' && !loaded) return
    // Preserve a task recovered from an older receipt before replacing that receipt.
    const result = { status, actual: actual.trim(), at: Date.now() }
    save({ ...check, earlierTaskIds: earlierTasks(p, check), result }, selection.image)
  }
  return (
    <div className="pv-editor">
      <h3>{check.annotation.label}</h3>
      <Target check={check} />
      <RetestScope p={p} check={check} receipt={receipt} />
      <Instructions p={p} check={check} />
      <Comparison project={p.id} check={check} />
      {loaded ? (
        <p>Repeat the steps in the app, then record your manual result. Cancel if the app is blocked.</p>
      ) : (
        <p role="status">Loading preview… Wait for the app before recording a pass.</p>
      )}
      <label>
        Retest notes
        <textarea
          rows={2}
          maxLength={2000}
          placeholder="What happened this time?"
          value={actual}
          onChange={(e) => setActual(e.target.value)}
        />
      </label>
      <ScreenshotPicker project={p.id} check={check} selection={selection} />
      {check.result && <p>Recording a result replaces the last retest and its screenshot.</p>}
      <div className="pv-row">
        <button className="pv-text-button" onClick={cancel}>
          Cancel
        </button>
        <button className="btn" disabled={selection.busy} onClick={() => record('fail')}>
          <X size={14} />
          Fail
        </button>
        <button className="btn" disabled={selection.busy || !loaded} onClick={() => record('pass')}>
          <Check size={14} />
          Pass
        </button>
      </div>
    </div>
  )
}

export function CheckObservations({
  p,
  check,
  expanded,
}: {
  p: Project
  check: ReproCheck
  expanded: boolean
}) {
  return (
    <>
      <Target check={check} />
      <Instructions p={p} check={check} />
      <RetestTarget p={p} receipt={recordedRun(p, check)} recorded />
      {expanded && <Comparison project={p.id} check={check} />}
    </>
  )
}

function CheckDetails({ p, row, open }: Pick<Props, 'p' | 'open'> & { row: ShelfRow }) {
  const [expanded, setExpanded] = useState(false)
  const { check, task, link } = row
  const earlier = earlierTasks(p, check)
  const run = recordedRun(p, check)
  const images = Number(!!check.before) + Number(!!check.result?.image)
  return (
    <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary>
        <span>Steps and results</span>
        {images > 0 && <span className="pv-image-count">{images === 1 ? '1 image' : '2 images'}</span>}
      </summary>
      <CheckObservations p={p} check={check} expanded={expanded} />
      {check.taskId && !task && <p>Current task unavailable · {check.taskId}</p>}
      {expanded && link?.status === 'due' && link.target && <RetestTarget p={p} receipt={link.target} />}
      {task && link && (
        <div className="pv-target">
          <strong>Current feedback task</strong>
          <button
            key={task.id}
            className="pv-text-button"
            title={'Task ' + task.id}
            onClick={() => open({ kind: 'task', id: task.id })}
          >
            Open linked task · {task.title}
          </button>
          <span>Created {new Date(task.at).toLocaleString()}</span>
          <span>
            Assigned to {agentLabel(p.workers, unique(p.workers, task.worker)) || 'unavailable agent'}
          </span>
          {link.target && (
            <span>
              Latest attempt · <bdi>{link.target.attempt}</bdi>
            </span>
          )}
          {link.conflict && <span>{link.conflict}</span>}
        </div>
      )}
      {earlier.length > 0 && (
        <div className="pv-target">
          <strong>Earlier feedback tasks</strong>
          {earlier.map((id) => {
            const old = unique(p.tasks, id)
            return old ? (
              <button
                key={id}
                className="pv-text-button"
                title={'Task ' + id}
                onClick={() => open({ kind: 'task', id })}
              >
                {run?.task === id ? 'Open recorded task' : 'Open earlier task'} · {old.title}
              </button>
            ) : (
              <span key={id}>Task unavailable · {id}</span>
            )
          })}
        </div>
      )}
    </details>
  )
}

function CheckList({
  store,
  show,
  p,
  open,
  actions,
  reveal,
  filter,
  setFilter,
}: Pick<Props, 'store' | 'show' | 'p' | 'open'> & {
  actions: ReturnType<typeof useCheckActions>
  reveal?: string
  filter: ShelfFilter
  setFilter: (value: ShelfFilter) => void
}) {
  const [deleting, setDeleting] = useState<ReproCheck>()
  const list = useRef<HTMLDivElement>(null)
  const stale = !store.current()
  const rows = shelfRows(p, store.checks, stale)
  const linked = !stale && rows.all.some(({ check }) => check.taskId)
  const active = linked ? filter : 'all'
  const follow: Props['open'] = (panel) => {
    if (actions.canOpen()) open(panel)
  }
  // A saved verdict can move a row out of the active filter. Reveal it
  // once by ID without overriding any later filter choices.
  const [returning, setReturning] = useState(reveal)
  const returned = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // Saving makes the pane inert until its write lock has released.
    if (!returning || actions.pending) return
    if (!returned.current && active !== 'all') return setFilter('all')
    returned.current?.focus({ preventScroll: true })
    returned.current?.scrollIntoView({ block: 'center' })
    setReturning(undefined)
  }, [returning, active, setFilter, actions.pending])
  return (
    <div className="pv-notes" ref={list}>
      <h3>Reproduction checks</h3>
      {stale ? (
        <p role="status">Saved checks changed. Copy your local notes before reloading.</p>
      ) : store.checks.length ? (
        <p>
          {store.temporary ? 'Manual results in this tab only.' : 'Manual results stay in this browser.'}
          {linked && ' Due and Failed show checks for the latest linked attempt.'}
        </p>
      ) : (
        <p>Save a check from an annotation to retest it later.</p>
      )}
      {linked && (
        <ShelfFilters
          rows={rows}
          active={active}
          choose={(value) => {
            setDeleting(undefined)
            setFilter(value)
            list.current?.scrollTo(0, 0)
          }}
        />
      )}
      {rows[active].map((row) => {
        const { check, task, link, historical, verdict } = row
        const { id, annotation, result } = check
        // A check remembers the original selection. A submitted or moved
        // assignment follows its actual owner, including after a restart.
        const recipient = check.taskId ? task?.worker : check.worker
        const agent = unique(p.workers, recipient)
        const owner = agent?.archived ? undefined : agent
        const name = agentLabel(p.workers, owner)
        const replace = !owner && !!check.taskId && p.workers.some((agent) => !agent.archived)
        return (
          <div key={id} className="pv-check">
            <div className="pv-row">
              <strong>{annotation.label}</strong>
              <button
                className="icon-btn"
                title="Edit check"
                disabled={stale}
                aria-label={'Edit check ' + annotation.label}
                onClick={() => show({ kind: 'edit', check })}
              >
                <Pencil size={14} />
              </button>
              <button
                className="icon-btn"
                title="Delete check"
                disabled={stale}
                aria-label={'Delete check ' + annotation.label}
                onClick={() => setDeleting(check)}
              >
                <Trash2 size={14} />
              </button>
            </div>
            {deleting === check ? (
              <div className="pv-row">
                Delete this check?
                <button className="pv-text-button" onClick={() => setDeleting(undefined)}>
                  Cancel
                </button>
                <button className="btn" onClick={() => actions.remove(check)}>
                  Delete
                </button>
              </div>
            ) : (
              <>
                <div className="pv-check-meta" tabIndex={-1} ref={id === returning ? returned : undefined}>
                  <span data-result={historical ? undefined : result?.status}>{verdict}</span>
                  <span>
                    {annotation.viewport.name} · {historical && owner && 'Draft for '}
                    {name || 'Unassigned'}
                  </span>
                </div>
                {task && link && <ShelfFix p={p} task={task} link={link} open={follow} />}
                {check.taskId && !task && <p>Linked task unavailable.</p>}
                <CheckDetails p={p} row={row} open={follow} />
                {!owner && (
                  <p>
                    {replace
                      ? 'Linked agent unavailable. Choose an active agent in the next draft.'
                      : p.workers.some((w) => !w.archived)
                        ? 'Edit this check to choose an active agent before drafting feedback.'
                        : 'Add or restore an agent before drafting feedback.'}
                  </p>
                )}
                <div className="pv-row" key={JSON.stringify([check.taskId, check.editVersion, owner?.id])}>
                  <button
                    key={link && actionKey(link)}
                    disabled={stale}
                    className="btn"
                    aria-label={'Retest ' + annotation.label}
                    onClick={() =>
                      actions.canOpen() &&
                      show({ kind: 'confirm', check, receipt: link?.target ?? undefined })
                    }
                  >
                    <RotateCw size={14} />
                    Retest
                  </button>
                  <button
                    className="pv-text-button"
                    aria-label={'Draft feedback for ' + annotation.label}
                    disabled={stale || (!owner && !replace)}
                    onClick={() => follow(actions.draft(check, owner?.id || ''))}
                  >
                    <ClipboardList size={14} />
                    Draft feedback
                  </button>
                </div>
                {owner && check.taskId && <p>New feedback creates a separate assignment for {name}.</p>}
              </>
            )}
          </div>
        )
      })}
    </div>
  )
}

export function CheckPane(props: Props) {
  const { store, view, cancel, show, start, p } = props
  const [filter, setFilter] = useState<ShelfFilter>('all')
  const actions = useCheckActions(p, store, view, show)
  const { save, warning, pending } = actions
  function content() {
    if (view.kind === 'checks')
      return (
        <CheckList {...props} actions={actions} reveal={view.reveal} filter={filter} setFilter={setFilter} />
      )
    const { check, expired } = view
    const back = expired ? () => show({ kind: 'checks', reveal: check.id }) : cancel
    if (view.kind === 'confirm' || (view.kind === 'create' && check.annotation.url !== props.url)) {
      if (expired) return <Expired reason={expired} cancel={back} />
      return (
        <div className="pv-editor">
          <h3>
            {view.kind === 'create' ? 'Review' : 'Retest'} {check.annotation.label}
          </h3>
          <Target check={check} />
          {view.kind === 'confirm' && <RetestScope p={p} check={check} receipt={view.receipt} />}
          <p>
            Open this URL in the sandbox and restore its viewport? Only continue if you trust the running app.{' '}
            {view.kind === 'create'
              ? 'This note is from a different page.'
              : 'You’ll repeat the steps manually.'}
          </p>
          <div className="pv-row">
            <button className="btn" onClick={cancel}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => actions.canOpen() && start(check)}>
              Open preview
            </button>
          </div>
          {view.kind === 'confirm' && <Instructions p={p} check={check} />}
        </div>
      )
    }
    if (view.kind === 'retest')
      return (
        <Retest
          p={p}
          check={check}
          expired={expired}
          cancel={back}
          save={save}
          loaded={props.loaded}
          receipt={view.receipt}
        />
      )
    return (
      <CheckEditor
        check={check}
        p={p}
        expired={expired}
        cancel={back}
        save={save}
        agents={p.workers.filter((w) => !w.archived)}
      />
    )
  }
  return (
    <section className="pv-feedback pv-checks" aria-label="Saved checks" aria-busy={pending} inert={pending}>
      {pending && <small className="pv-info">Saving check…</small>}
      {warning && (
        <div className="pv-error" role="status">
          {warning}
        </div>
      )}
      {content()}
    </section>
  )
}
