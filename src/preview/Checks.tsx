import { useState } from 'react'
import { Check, ClipboardList, Pencil, RotateCw, Trash2, X } from 'lucide-react'
import type { DetailProps, Worker } from '../types'
import { checkContext, checkLimit, type ReproCheck, type useReproChecks } from './repro'
import './checks.css'

export type CheckView =
  { kind: 'checks' } | { kind: 'create' | 'edit' | 'confirm' | 'retest'; check: ReproCheck }

type Props = Pick<DetailProps, 'p' | 'open'> & {
  store: ReturnType<typeof useReproChecks>
  view: CheckView
  show: (view: CheckView) => void
  cancel: () => void
  start: (check: ReproCheck) => void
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

function Instructions({ check }: { check: ReproCheck }) {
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
          <dt>Last retest · {new Date(check.result.at).toLocaleString()}</dt>
          <dd>
            {check.result.status === 'pass' ? 'Passed' : 'Failed'}
            {check.result.actual && ' · ' + check.result.actual}
          </dd>
        </>
      )}
    </dl>
  )
}

type FormProps = {
  check: ReproCheck
  cancel: () => void
  save: (check: ReproCheck) => void
}

function CheckEditor({
  check,
  cancel,
  save,
  agents,
  creating,
}: FormProps & { agents: Worker[]; creating: boolean }) {
  const initialSteps = check.steps ?? check.annotation.note
  const [steps, setSteps] = useState(initialSteps)
  const [keepNote, setKeepNote] = useState(true)
  const distinct = (creating || !!check.steps) && !steps.includes(check.annotation.note.trim())
  const [expected, setExpected] = useState(check.expected)
  const [actual, setActual] = useState(check.actual)
  const [worker, setWorker] = useState(check.worker)
  const changed =
    steps.trim() !== initialSteps || expected.trim() !== check.expected || actual.trim() !== check.actual
  return (
    <form
      className="pv-editor"
      onSubmit={(e) => {
        e.preventDefault()
        const separate = distinct && keepNote
        save({
          ...check,
          annotation: separate ? check.annotation : { ...check.annotation, note: steps.trim() },
          steps: separate ? steps.trim() : undefined,
          expected: expected.trim(),
          actual: actual.trim(),
          worker,
          result: changed ? undefined : check.result,
        })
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
              {a.name}
              {a.branch && ' · ' + a.branch}
            </option>
          ))}
        </select>
      </label>
      <p>Saved in this browser with the full URL. Leave out secrets.</p>
      {changed && check.result && <p role="status">Changing the steps or results clears the last retest.</p>}
      <div className="pv-row">
        <button type="button" className="btn" onClick={cancel}>
          Cancel
        </button>
        <button className="btn primary" disabled={!steps.trim() || !expected.trim() || !actual.trim()}>
          Save check
        </button>
      </div>
    </form>
  )
}

function Retest({ check, cancel, save }: FormProps) {
  const [actual, setActual] = useState('')
  function record(status: 'pass' | 'fail') {
    save({ ...check, result: { status, actual: actual.trim(), at: Date.now() } })
  }
  return (
    <div className="pv-editor">
      <h3>{check.annotation.label}</h3>
      <Target check={check} />
      <Instructions check={check} />
      <p>Repeat the steps in the app, then record your result. Cancel if the app is blocked.</p>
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
      <div className="pv-row">
        <button className="pv-text-button" onClick={cancel}>
          Cancel
        </button>
        <button className="btn" onClick={() => record('fail')}>
          <X size={14} />
          Fail
        </button>
        <button className="btn" onClick={() => record('pass')}>
          <Check size={14} />
          Pass
        </button>
      </div>
    </div>
  )
}

function CheckList({ store, show, p, open }: Pick<Props, 'store' | 'show' | 'p' | 'open'>) {
  const [deleting, setDeleting] = useState('')
  return (
    <div className="pv-notes">
      <h3>Reproduction checks</h3>
      <p>
        {store.checks.length
          ? 'Manual results stay in this browser.'
          : 'Save a check from an annotation to retest it later.'}
      </p>
      {store.checks.map((check) => {
        const { id, annotation, result } = check
        const owner = p.workers.find((w) => w.id === check.worker && !w.archived)
        return (
          <div key={id} className="pv-check">
            <div className="pv-row">
              <strong>{annotation.label}</strong>
              <button
                className="icon-btn"
                title="Edit check"
                aria-label={'Edit check ' + annotation.label}
                onClick={() => show({ kind: 'edit', check })}
              >
                <Pencil size={14} />
              </button>
              <button
                className="icon-btn"
                title="Delete check"
                aria-label={'Delete check ' + annotation.label}
                onClick={() => setDeleting(id)}
              >
                <Trash2 size={14} />
              </button>
            </div>
            {deleting === id ? (
              <div className="pv-row">
                Delete this check?
                <button className="pv-text-button" onClick={() => setDeleting('')}>
                  Cancel
                </button>
                <button className="btn" onClick={() => store.remove(id)}>
                  Delete
                </button>
              </div>
            ) : (
              <>
                <div className="pv-check-meta">
                  <span data-result={result?.status}>
                    {result ? (result.status === 'pass' ? 'Passed' : 'Failed') : 'Not retested'}
                  </span>
                  <span>
                    {annotation.viewport.name} · {owner?.name || 'Unassigned'}
                  </span>
                </div>
                <details>
                  <summary>Steps and results</summary>
                  <Target check={check} />
                  <Instructions check={check} />
                </details>
                {!owner && (
                  <p>
                    {p.workers.some((w) => !w.archived)
                      ? 'Edit this check to choose an active agent before drafting feedback.'
                      : 'Add or restore an agent before drafting feedback.'}
                  </p>
                )}
                <div className="pv-row">
                  <button
                    className="btn"
                    aria-label={'Retest ' + annotation.label}
                    onClick={() => show({ kind: 'confirm', check })}
                  >
                    <RotateCw size={14} />
                    Retest
                  </button>
                  <button
                    className="pv-text-button"
                    aria-label={'Draft feedback for ' + annotation.label}
                    disabled={!owner}
                    onClick={() =>
                      owner && open({ kind: 'task', worker: owner.id, contextDraft: checkContext(check) })
                    }
                  >
                    <ClipboardList size={14} />
                    Draft feedback
                  </button>
                </div>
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
  function save(check: ReproCheck) {
    store.save(check)
    show({ kind: 'checks' })
  }
  function content() {
    if (view.kind === 'checks') return <CheckList {...props} />
    const { check } = view
    // Don't reopen or overwrite a different version after a cross-tab storage change.
    const current = store.checks.find((item) => item.id === check.id)
    const stale =
      view.kind === 'create'
        ? store.checks.length >= checkLimit
        : JSON.stringify(current) !== JSON.stringify(check)
    if (stale)
      return (
        <div className="pv-editor">
          <p role="status">The checklist changed in another tab. Review it before continuing.</p>
          <button className="btn" onClick={() => show({ kind: 'checks' })}>
            Back to checks
          </button>
        </div>
      )
    if (view.kind === 'confirm')
      return (
        <div className="pv-editor">
          <h3>Retest {check.annotation.label}</h3>
          <Target check={check} />
          <p>
            Open this URL in the sandbox and restore its viewport? Only continue if you trust the running app.
            You’ll repeat the steps manually.
          </p>
          <div className="pv-row">
            <button className="btn" onClick={cancel}>
              Cancel
            </button>
            <button className="btn primary" onClick={() => start(check)}>
              Open preview
            </button>
          </div>
          <Instructions check={check} />
        </div>
      )
    if (view.kind === 'retest') return <Retest check={check} cancel={cancel} save={save} />
    return (
      <CheckEditor
        check={check}
        creating={view.kind === 'create'}
        cancel={cancel}
        save={save}
        agents={p.workers.filter((w) => !w.archived)}
      />
    )
  }
  return (
    <section className="pv-feedback pv-checks" aria-label="Saved checks">
      {content()}
    </section>
  )
}
