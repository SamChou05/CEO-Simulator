import { useMemo, useState } from 'react'
import { ChevronRight, Clock3, Eye, MessageSquareText, Repeat2 } from 'lucide-react'
import { completionText, matchesCompletionTitle } from '../../server/completion-text.mjs'
import { uniqueById } from '../records'
import { usePanel } from './context'
import type { RuleSettings } from './copyRuleSources'

type SummaryProps = {
  sender: string
  recipient?: string
  settings: RuleSettings
  invalidFilter: boolean
  paused: boolean
}

export function RuleSummary({ sender, recipient, settings, invalidFilter, paused }: SummaryProps) {
  const { titleContains, defer, includeResult, note } = settings
  const hasNote = !!note.trim()
  return (
    <>
      <dl className="rule-facts">
        <dt>
          <Repeat2 size={15} aria-hidden="true" />
          When
        </dt>
        <dd>
          {invalidFilter ? (
            <span className="rd-warn">Enter a valid title phrase</span>
          ) : (
            <>
              Each time <bdi>{sender}</bdi> completes a task
              {titleContains !== undefined && (
                <>
                  {' '}
                  with “<bdi>{titleContains.trim()}</bdi>” in the title
                </>
              )}
            </>
          )}
        </dd>
        <dt>
          <MessageSquareText size={15} aria-hidden="true" />
          Includes
        </dt>
        <dd aria-live="polite" aria-atomic="true">
          {hasNote ? 'Task title and your note' : includeResult ? 'Task title' : 'Task title only'}
          {includeResult && ', plus the final report if available'}
        </dd>
        <dt>
          <Clock3 size={15} aria-hidden="true" />
          Timing
        </dt>
        <dd aria-live="polite" aria-atomic="true">
          {paused && <strong>Paused · </strong>}
          {!defer ? (
            'As soon as possible'
          ) : recipient ? (
            <>
              With <bdi>{recipient}</bdi>’s next assignment
            </>
          ) : (
            'With each recipient’s next assignment'
          )}
        </dd>
      </dl>
      <p className="rd-muted">
        Saving sends no message. The rule covers this project, including work in progress. Updates wait for
        any required approval.
      </p>
    </>
  )
}

const sample = {
  title: 'Fix the checkout form',
  result: 'Fixed the validation error and added a regression test. All 12 tests passed.',
}

type Props = {
  from: string
  titleContains?: string
  note: string
  includeResult: boolean
  draftTitle?: string
}

export function RulePreview(props: Props) {
  const [expanded, expand] = useState(false)
  return (
    <details className="rule-preview" onToggle={(event) => expand(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={14} aria-hidden="true" />
        <Eye size={15} aria-hidden="true" />
        Preview message
      </summary>
      {expanded && <Example {...props} />}
    </details>
  )
}

function Example({ from, titleContains, note, includeResult, draftTitle }: Props) {
  const { p } = usePanel()
  const [id, choose] = useState('')
  const candidates = useMemo(
    () =>
      uniqueById(p.tasks)
        .filter(
          (t) =>
            t.worker === from &&
            t.status === 'completed' &&
            !t.planOnly &&
            !t.proposal &&
            typeof t.title === 'string',
        )
        .slice(0, 8),
    [p.tasks, from],
  )
  const selected = candidates.find((t) => t.id === id)
  const matching = candidates.filter((t) => matchesCompletionTitle(t.title, titleContains)).length
  const task = selected ?? (draftTitle ? { title: draftTitle } : sample)
  const match = matchesCompletionTitle(task.title, titleContains)
  return (
    <div className="rd-stack rd-tight">
      <span className="rd-muted" role="status" aria-label="Recent title matches">
        {candidates.length
          ? `This draft matches ${matching} of ${candidates.length} recent eligible task titles completed by this sender.`
          : 'No eligible completed titles from this sender.'}{' '}
        Past tasks won’t send an update.
      </span>
      {candidates.length > 0 && (
        <select aria-label="Preview task" value={selected?.id ?? ''} onChange={(e) => choose(e.target.value)}>
          <option value="">{draftTitle ? 'Draft task' : 'Example task'}</option>
          <optgroup label="Completed by this sender">
            {candidates.map((task, i) => (
              <option key={task.id} value={task.id}>
                {i + 1}. {task.title.slice(0, 90)}
              </option>
            ))}
          </optgroup>
        </select>
      )}
      {titleContains !== undefined && (
        <strong role="status">
          {match ? 'Title matches' : 'Title does not match. This update would be skipped.'}
        </strong>
      )}
      <div className="rule-preview-text" role="region" aria-label="Message preview" dir="auto" tabIndex={0}>
        {completionText({ note, includeResult }, task)}
      </div>
      <span className="rd-muted">
        {includeResult && selected && !selected.result && 'This task has no report. '}
        {selected
          ? 'Selected task.'
          : draftTitle
            ? 'Draft task. ' +
              (includeResult ? 'The final report will be added if available. ' : '') +
              'Previewing sends nothing.'
            : 'Sample task. Previewing sends nothing.'}
      </span>
    </div>
  )
}
