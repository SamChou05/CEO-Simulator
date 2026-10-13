import { useRef, useState } from 'react'
import { Check, ListPlus, Pencil, Plus, Scan, Trash2 } from 'lucide-react'
import type { DetailProps } from '../types'
import { agentLabel } from '../agentLabel'
import { feedbackContext, type Annotation, type Rect, type Viewport } from './annotations'

type Note = Annotation & { selected: boolean }

export function useFeedback(url: string, viewport: Viewport) {
  const next = useRef(1)
  const [notes, setNotes] = useState<Note[]>([])
  const [draft, setDraft] = useState<Note>()
  const selected = notes.filter((note) => note.selected)

  function mark(rect: Rect) {
    if (draft) setDraft({ ...draft, rect })
    else setDraft({ id: next.current, url, viewport, rect, label: '', note: '', selected: true })
  }
  function save() {
    if (!draft) return
    if (draft.id === next.current) {
      next.current++
      setNotes([...notes, draft])
    } else {
      setNotes(notes.map((n) => (n.id === draft.id ? draft : n)))
    }
    setDraft(undefined)
  }
  function toggle(id: number) {
    setNotes(notes.map((n) => (n.id === id ? { ...n, selected: !n.selected } : n)))
  }
  function remove(id: number) {
    setNotes(notes.filter((n) => n.id !== id))
  }
  const visible = notes.filter(
    (n) => n.url === url && n.viewport.name === viewport.name && n.id !== draft?.id,
  )
  return { notes, visible, selected, draft, setDraft, mark, save, toggle, remove }
}

export type Feedback = ReturnType<typeof useFeedback>

function NoteEditor({ feedback, draft }: { feedback: Feedback; draft: Note }) {
  const { viewport, rect } = draft
  const fields = [
    ['x', 'X', 0, viewport.width - 1],
    ['y', 'Y', 0, viewport.height - 1],
    ['width', 'Width', 1, viewport.width - rect.x],
    ['height', 'Height', 1, viewport.height - rect.y],
  ] as const
  return (
    <form
      className="pv-editor"
      onSubmit={(event) => {
        event.preventDefault()
        feedback.save()
      }}
    >
      <h3>Area #{draft.id}</h3>
      <label>
        Label
        <input
          autoFocus
          required
          maxLength={80}
          placeholder="Save button"
          value={draft.label}
          onChange={(e) => feedback.setDraft({ ...draft, label: e.target.value })}
        />
      </label>
      <label>
        Reproduction notes
        <textarea
          required
          rows={5}
          maxLength={4000}
          placeholder="Include navigation and scroll steps, what happened and what you expected."
          value={draft.note}
          onChange={(e) => feedback.setDraft({ ...draft, note: e.target.value })}
        />
      </label>
      <div className="pv-coords">
        {fields.map(([field, title, min, max]) => (
          <label key={field}>
            {title}
            <input
              type="number"
              min={min}
              max={max}
              required
              value={rect[field]}
              onChange={(e) =>
                feedback.setDraft({ ...draft, rect: { ...rect, [field]: Number(e.target.value) } })
              }
            />
          </label>
        ))}
      </div>
      <p>Drag again to redraw, or enter CSS pixels from the top left.</p>
      <div className="pv-row">
        <button className="btn" type="button" onClick={() => feedback.setDraft(undefined)}>
          Cancel
        </button>
        <button className="btn primary" disabled={!draft.label.trim() || !draft.note.trim()}>
          <Check size={15} />
          Save note
        </button>
      </div>
    </form>
  )
}

type FeedbackProps = Pick<DetailProps, 'p' | 'open'> & {
  feedback: Feedback
  worker: string
  onWorker: (id: string) => void
  onEdit: (note: Note) => void
  onCheck: (note: Annotation, worker: string) => void
  checksFull: boolean
}

export function FeedbackPane({
  feedback,
  p,
  open,
  worker,
  onWorker,
  onEdit,
  onCheck,
  checksFull,
}: FeedbackProps) {
  const { draft, notes, selected, toggle, remove, mark } = feedback
  const agents = p.workers.filter((worker) => !worker.archived)
  const owner = agents.find((w) => w.id === worker)
  return (
    <section className="pv-feedback" aria-label="Preview feedback">
      {draft ? (
        <NoteEditor feedback={feedback} draft={draft} />
      ) : (
        <>
          <div className="pv-notes">
            <div className="pv-row">
              <h3>Feedback</h3>
              <button className="pv-text-button" onClick={() => mark({ x: 0, y: 0, width: 120, height: 60 })}>
                <Scan size={14} />
                Enter coordinates
              </button>
            </div>
            <p>Drag over the preview to add a note. Turn off Annotate to interact with the app.</p>
            {checksFull && <p>Delete a saved check to make room for another.</p>}
            {notes.map((n) => (
              <div className="pv-note" key={n.id}>
                <div className="pv-row">
                  <label>
                    <input
                      type="checkbox"
                      checked={n.selected}
                      onChange={() => toggle(n.id)}
                      aria-label={'Include ' + n.label}
                    />
                    <strong>
                      #{n.id} {n.label}
                    </strong>
                  </label>
                  <button
                    className="icon-btn"
                    title={'Edit ' + n.label}
                    aria-label={'Edit ' + n.label}
                    onClick={() => onEdit(n)}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    className="icon-btn"
                    title="Delete note"
                    aria-label={'Delete ' + n.label}
                    onClick={() => remove(n.id)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <p>{n.note}</p>
                <small title={n.url}>
                  {n.viewport.name} · {n.url}
                </small>
                <button
                  className="pv-text-button"
                  aria-label={'Save check for ' + n.label}
                  disabled={checksFull}
                  onClick={() => onCheck(n, owner?.id ?? '')}
                >
                  <ListPlus size={14} />
                  Save check
                </button>
              </div>
            ))}
          </div>
          <div className="pv-task">
            {agents.length ? (
              <label>
                Assign to
                <select value={owner?.id ?? ''} onChange={(e) => onWorker(e.target.value)}>
                  {!owner && (
                    <option value="" disabled>
                      Choose an active agent
                    </option>
                  )}
                  {agents.map((agent) => (
                    <option value={agent.id} key={agent.id}>
                      {agentLabel(p.workers, agent)}
                      {agent.branch ? ' · ' + agent.branch : ''}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>Add an agent to this project before drafting a task.</p>
            )}
            <button
              className="btn primary"
              disabled={!selected.length || !owner}
              onClick={() =>
                owner &&
                open({
                  kind: 'task',
                  worker: owner.id,
                  evidenceKind: 'preview',
                  contextDraft: feedbackContext(selected),
                })
              }
            >
              <Plus size={15} />
              Draft task ({selected.length})
            </button>
            <p>Drafts include each selected note’s full start URL. Notes clear when you close the preview.</p>
          </div>
        </>
      )}
    </section>
  )
}
