import { useId, useLayoutEffect, useRef, useState } from 'react'
import { BookOpenCheck, ChevronRight, ExternalLink, History } from 'lucide-react'
import { statuses } from '../model'
import type { DecisionRef, DetailProps, Note, Project, Task } from '../types'
import './decisions.css'

type Source = Pick<DetailProps, 'p' | 'open'>
type ChooserProps = {
  p: Project
  selected: DecisionRef[]
  onChange: (refs: DecisionRef[]) => void
}
type RequirementsProps = Source & {
  task: Task
  busy: boolean
  onConfirm?: (ref: DecisionRef, revision: number) => void
}

const valid = (revision: number) => Number.isSafeInteger(revision) && revision > 0
const version = (note: Note) => (note.revision === undefined ? 1 : note.revision)

// Only an unambiguous decision in this project can supply a revision.
function decisions(notes: Note[]) {
  const index = new Map<string, Note | undefined>()
  for (const note of notes) {
    const usable =
      note.decision === true &&
      typeof note.id === 'string' &&
      note.id.trim() &&
      valid(version(note)) &&
      typeof note.text === 'string' &&
      note.text.trim()
    index.set(note.id, usable && !index.has(note.id) ? note : undefined)
  }
  return index
}

function changed(note: Note | undefined, pin: DecisionRef) {
  return !note || note.withdrawn || version(note) !== pin.revision
}

function pinnedText(note: Note | undefined, ref: DecisionRef) {
  if (!note) return 'Decision unavailable · ' + ref.id
  if (version(note) === ref.revision) return note.text
  return (
    note.history?.find((entry) => entry.revision === ref.revision)?.text ||
    'Text unavailable for this version.'
  )
}

export function DecisionChooser({ p, selected, onChange }: ChooserProps) {
  // An edit can remove an existing pin. Restoring it must not accept a newer revision.
  const [original] = useState(() => new Map(selected.map((ref) => [ref.id, ref])))
  const index = decisions(p.notes)
  const pins = new Set(selected.map((ref) => ref.id))
  const choices = new Map<string, DecisionRef>()
  for (const [id, note] of index) {
    if (note && !note.withdrawn) choices.set(id, original.get(id) ?? { id, revision: version(note) })
  }
  // Keep missing and withdrawn selections available for removal.
  for (const pin of selected) choices.set(pin.id, pin)
  if (!choices.size) return null
  const needsReview = selected.some((ref) => changed(index.get(ref.id), ref))
  return (
    <details className="rd-deps dg-chooser" open={original.size > 0}>
      <summary>
        <BookOpenCheck size={15} />
        <span>Require decisions{selected.length > 0 && ' (' + selected.length + ')'}</span>
        {needsReview && (
          <span className="rd-warn" role="status">
            Needs review
          </span>
        )}
        <ChevronRight size={14} />
      </summary>
      <div className="rd-choices">
        {[...choices.values()].map((pin) => {
          const { id } = pin
          const note = index.get(id)
          const current = note && version(note)
          return (
            <label key={id} className="rd-check">
              <input
                type="checkbox"
                checked={pins.has(id)}
                onChange={(event) =>
                  onChange(
                    event.target.checked ? [...selected, pin] : selected.filter((ref) => ref.id !== id),
                  )
                }
              />
              <span className="rd-fill rd-stack rd-tight">
                <span className="rd-copy">{pinnedText(note, pin)}</span>
                {!note || note.withdrawn ? (
                  <span className="rd-muted rd-warn">
                    {note?.withdrawn ? 'Withdrawn' : 'Missing'} · Uncheck to remove.
                  </span>
                ) : current !== pin.revision ? (
                  <span className="rd-muted rd-warn">
                    Current v{current} · {note.text}
                    <br />
                    {original.has(id)
                      ? 'Review this change in task details.'
                      : 'Uncheck and reselect to use the current version.'}
                  </span>
                ) : null}
              </span>
              <span className="rd-pill">v{pin.revision}</span>
            </label>
          )
        })}
      </div>
    </details>
  )
}

// A live change can replace the assignment while the user is scrolled
// to a decision. Only the exact pin advance requested here may carry the
// review forward to the next decision without reopening task details.
function approvalFields(task: Task, decisionRefs = task.decisionRefs) {
  const { assignmentVersion, attempts, checkRuns, result, ...fields } = task
  return JSON.stringify({ ...fields, decisionRefs })
}

function useApprovalScope(task: Task, enabled: boolean) {
  const [seen, setSeen] = useState(enabled ? task.assignmentVersion : undefined)
  const expected = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const requested = expected.current
    expected.current = undefined
    if (!enabled) setSeen(undefined)
    else if (!seen || (requested && approvalFields(task) === requested)) setSeen(task.assignmentVersion)
  }, [task.assignmentVersion, enabled])
  function choosing(ref: DecisionRef, revision: number) {
    const pins = task.decisionRefs?.map((pin) => (pin.id === ref.id ? { id: pin.id, revision } : pin))
    expected.current = approvalFields(task, pins)
  }
  return { changed: !!seen && !!task.assignmentVersion && task.assignmentVersion !== seen, choosing }
}

export function DecisionRequirements({ p, task, open, busy, onConfirm }: RequirementsProps) {
  const prefix = useId()
  const refs = task.decisionRefs
  const index = decisions(refs?.length ? p.notes : [])
  const needsReview = refs?.some((ref) => changed(index.get(ref.id), ref))
  const scope = useApprovalScope(task, !!onConfirm && !!needsReview)
  if (!refs?.length) return null
  const ended = task.status === 'completed' || task.status === 'cancelled'
  const proposal = task.status === 'blocked' && task.planOnly && task.proposal && !!onConfirm
  const active =
    task.status === 'working' ||
    (task.status === 'blocked' && !proposal) ||
    p.workers.some((w) => w.run?.task === task.id)
  const editable =
    !active && (proposal || ['queued', 'waiting', 'failed', 'interrupted'].includes(task.status))
  return (
    <section className="rd-stack rd-tight dg-required">
      <h4 className="rd-name rd-inline">
        <BookOpenCheck size={15} /> Required decisions
      </h4>
      {ended && (
        <p className="rd-muted">
          {task.status === 'completed' ? 'Completed' : 'Cancelled'} work keeps these versions for historical
          reference.
        </p>
      )}
      {needsReview && active && !ended && (
        <p className="rd-muted">A decision changed during active work. The result requires review.</p>
      )}
      {refs.map((ref, i) => {
        const note = index.get(ref.id)
        const current = note && version(note)
        const revised = current !== undefined && current > ref.revision
        const invalid =
          current === undefined || note?.withdrawn || !valid(ref.revision) || current < ref.revision
        const description = prefix + '-' + i
        return (
          <article key={ref.id} className="rd-box">
            <div className="rd-inline rd-wrap">
              <strong>Pinned v{ref.revision}</strong>
              {note?.withdrawn && <span className="rd-warn">Withdrawn v{current}</span>}
              {note && (
                <button
                  type="button"
                  className="rd-link"
                  aria-describedby={description}
                  onClick={() => open({ kind: 'brief', id: ref.id })}
                >
                  Open decision <ExternalLink size={12} />
                </button>
              )}
            </div>
            <p className="rd-copy" id={description}>
              {pinnedText(note, ref)}
            </p>
            {note && !note.withdrawn && revised && (
              <div className="dg-current">
                <strong>Current v{current}</strong>
                <p className="rd-copy" id={description + '-latest'}>
                  {note.text}
                </p>
              </div>
            )}
            {invalid && !ended && !proposal && (
              <p className="rd-muted rd-warn">
                Edit the task to remove this{' '}
                {note?.withdrawn ? 'withdrawn decision' : 'unavailable requirement'}.
              </p>
            )}
            {onConfirm &&
              editable &&
              !invalid &&
              revised &&
              (scope.changed ? (
                <div className="rd-stack rd-tight">
                  <span role="status">The assignment changed while you were reviewing this decision.</span>
                  <button
                    type="button"
                    className="rd-btn rd-mini"
                    disabled={busy}
                    onClick={() => open({ kind: 'task', id: task.id })}
                  >
                    Review updated task <ChevronRight size={14} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  key={JSON.stringify([task.assignmentVersion, ref.revision, current])}
                  className="rd-btn rd-mini"
                  disabled={busy || !task.assignmentVersion}
                  aria-describedby={description + '-latest'}
                  onClick={() => {
                    scope.choosing(ref, current)
                    onConfirm(ref, current)
                  }}
                >
                  Use v{current}
                </button>
              ))}
          </article>
        )
      })}
    </section>
  )
}

export function DecisionHistory({ p, note, open }: Source & { note: Note }) {
  if (note.decision !== true) return null
  const older = (note.history || [])
    .filter((item) => valid(item.revision) && item.revision < version(note))
    .sort((a, b) => b.revision - a.revision)
  const affected = p.tasks.flatMap((task) => {
    const pin = task.decisionRefs?.find((ref) => ref.id === note.id)
    return task.status !== 'cancelled' && pin && changed(note, pin) ? [{ task, pin }] : []
  })
  if (!older.length && !affected.length) return null
  return (
    <details className="rd-deps dg-history">
      <summary>
        <History size={14} />
        {older.length > 0 && <span>History ({older.length})</span>}
        {older.length > 0 && affected.length > 0 && <span aria-hidden="true">·</span>}
        {affected.length > 0 && (
          <span>
            {affected.length} affected {affected.length === 1 ? 'task' : 'tasks'}
          </span>
        )}
        <ChevronRight size={14} />
      </summary>
      <div className="rd-stack rd-tight">
        {affected.map(({ task, pin }) => (
          <button
            key={task.id}
            className="rd-row"
            type="button"
            onClick={() => open({ kind: 'task', id: task.id })}
          >
            <span className="rd-fill">{task.title}</span>
            <span className="rd-muted">v{pin.revision}</span>
            <span className="rd-pill" data-status={task.status}>
              {statuses[task.status]}
            </span>
            <ChevronRight size={13} />
          </button>
        ))}
        {older.map(({ revision, text, at }) => (
          <div key={revision} className="dg-previous">
            <div className="rd-inline rd-wrap">
              <strong>v{revision}</strong>
              <span className="rd-muted">
                {new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}
              </span>
            </div>
            <p className="rd-copy">{text}</p>
          </div>
        ))}
      </div>
    </details>
  )
}
