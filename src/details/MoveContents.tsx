import { decisionRevision, readableDecision } from '../../server/decision-gates.mjs'
import { uniqueById } from '../records'
import type { Task } from '../types'
import type { SavedDraft } from '../useTaskDraft'
import { usePanel } from './context'
import './move-contents.css'

type Props = { task: Task; draft?: SavedDraft; feedback?: string }

// Reassign keeps the stored strings. Edit submits trimmed form values, with
// line breaks removed by the two single-line inputs.
function fields({ task, draft }: Props) {
  if (!draft) return task
  const { title, context, expected, files } = draft.content
  return {
    title: title.replace(/\r\n?/g, '\n').trim(),
    context: context.replace(/\r\n?/g, '\n').trim(),
    expected: expected.replace(/[\r\n]/g, '').trim(),
    files: files.replace(/[\r\n]/g, '').trim(),
  }
}

export function MoveContents({ task, draft, feedback }: Props) {
  const { p } = usePanel()
  const { title, context, expected, files } = fields({ task, draft })
  const refs = (draft ?? task).decisionRefs ?? []
  const notes = new Map(refs.length ? uniqueById(p.notes).map((note) => [note.id, note]) : [])
  const decisions = refs.map(({ id, revision }) => {
    const note = notes.get(id)
    if (p.activityStale || p.storageHold) return { revision, warning: 'Current version unverified' }
    if (!note || !readableDecision(note)) return { revision, warning: 'Missing or unavailable' }
    if (note.withdrawn) return { revision, warning: 'Withdrawn' }
    const current = decisionRevision(note)
    if (current !== revision) return { revision, warning: 'Changed · current v' + current }
    return { revision, text: note.text }
  })
  return (
    <details className="rd-move-contents">
      <summary>
        Preview assignment text
        {decisions.some((d) => d.warning) && <span className="rd-warn"> · Review decisions</span>}
      </summary>
      <div role="region" aria-label="Assignment text" aria-live="off" tabIndex={0}>
        {[
          ['Goal', title],
          ...(feedback ? [['Revision feedback', feedback]] : []),
          ['Context', context],
          ['Expected result', expected],
          ['File scope', files],
        ].map(([label, text]) => (
          <div key={label}>
            <strong>{label}</strong>
            {text ? <p dir="auto">{text}</p> : <p className="rd-muted">Not set</p>}
          </div>
        ))}
        {decisions.map(({ revision, warning, text }, i) => (
          <div key={i}>
            <strong>
              Required decision {i + 1} · v{revision}
            </strong>
            {warning ? <p className="rd-warn">{warning}</p> : <p dir="auto">{text}</p>}
          </div>
        ))}
      </div>
    </details>
  )
}
