import { TriangleAlert } from 'lucide-react'
import { Avatar } from '../Avatar'
import { by } from '../model'
import type { Issue, Project } from '../types'

export function recipientName(project: Project, issue: Issue) {
  const worker = by(project, issue.worker)
  const duplicate = project.workers.some((w) => w.id !== worker?.id && w.name === worker?.name)
  return (worker?.name || 'Unknown agent') + (duplicate ? ' · ' + issue.worker : '')
}

export function Owner({ project, issue }: { project: Project; issue: Issue }) {
  const worker = by(project, issue.worker)
  const task = project.tasks.find((t) => t.id === issue.task)
  return (
    <>
      <Avatar skin={worker?.skin} size={23} />
      <span className="ac-grow">
        <strong>{recipientName(project, issue)}</strong>
        <small>{task?.title || 'No linked task'}</small>
      </span>
    </>
  )
}

const labels = {
  recommendation: 'Recommendation',
  reason: 'Reason',
  context: 'Task context',
  expected: 'Expected outcome',
  files: 'Files',
  result: 'Result',
}
type Field = keyof typeof labels

function fieldValues(project: Project, issue: Issue) {
  const task = project.tasks.find((t) => t.id === issue.task)
  return {
    recommendation: issue.recommendation?.trim() ? issue.recommendation : undefined,
    reason: issue.reason,
    context: task?.context,
    expected: task?.expected,
    files: task?.files,
    result: issue.result,
  }
}

type Props = {
  project: Project
  issues: Issue[]
  ids: string[]
  confirm: boolean
  disabled: boolean
  setIds: (ids: string[]) => void
  suggest?: (answer: string) => void
}

export function GroupRecipients({ project, issues, ids, confirm, disabled, setIds, suggest }: Props) {
  const rows = issues
    .filter((i) => !confirm || ids.includes(i.id))
    .map((issue) => ({
      issue,
      values: fieldValues(project, issue),
    }))
  const common: Field[] = []
  const different: Field[] = []
  for (const key of Object.keys(labels) as Field[]) {
    const values = rows.map((row) => row.values[key] || '')
    if (!values.some(Boolean)) continue
    if (key === 'context' && rows.every(({ values }) => values.context === values.reason)) continue
    // Preserve case, line breaks and internal whitespace. An absent suggestion
    // is a meaningful difference from the other recipients' recommendation.
    if (new Set(values).size === 1) common.push(key)
    else different.push(key)
  }

  // Keep each recommendation next to its author but offer the same text
  // only once, at its first selected author.
  const choices = new Map<string, Issue | undefined>()
  let missing = 0
  for (const { issue, values } of rows) {
    const text = values.recommendation
    if (!text) missing++
    else if (!choices.get(text)) choices.set(text, ids.includes(issue.id) ? issue : undefined)
  }
  const distinct = choices.size
  const differences = different.filter((key) => key !== 'recommendation')

  function facts(fields: Field[], row: (typeof rows)[number], shared: boolean) {
    return fields.map((key) => {
      const text = row.values[key]
      const use =
        key === 'recommendation' && text && (shared ? ids.length > 0 : choices.get(text) === row.issue)
      if (shared && key === 'context')
        return (
          <details key={key}>
            <summary>{labels[key]}</summary>
            <p>{text}</p>
          </details>
        )
      return (
        <div key={key} className="ac-fact">
          <strong>{labels[key]}</strong> {text || <span className="ac-muted">Not provided</span>}
          {use && suggest && (
            <button
              type="button"
              className="ac-text"
              aria-label={
                shared
                  ? 'Use shared recommendation'
                  : 'Use recommendation from ' + recipientName(project, row.issue)
              }
              onClick={() => suggest(text)}
            >
              Use recommendation
            </button>
          )}
        </div>
      )
    })
  }

  return (
    <div className="ac-recipients">
      <h3>
        {confirm ? 'Recipients' : 'Choose questions'}{' '}
        <small>
          {ids.length} of {issues.length} selected
        </small>
      </h3>
      {different.length > 0 && (
        <div className="ac-differences">
          <TriangleAlert size={14} aria-hidden />
          <div>
            {different.includes('recommendation') && (
              <div>
                <strong>Recommendations</strong> · {distinct} {distinct === 1 ? 'choice' : 'choices'}
                {missing > 0 && ' · ' + missing + ' missing'}
              </div>
            )}
            {differences.length > 0 && (
              <div>
                <strong>Differences</strong> · {differences.map((key) => labels[key]).join(' · ')}
              </div>
            )}
          </div>
        </div>
      )}
      {common.length > 0 && (
        <div className="ac-common">
          <small>Same for all {rows.length} questions</small>
          {facts(common, rows[0], true)}
        </div>
      )}
      {rows.map((row) => {
        const { issue } = row
        const checked = ids.includes(issue.id)
        return (
          <section key={issue.id}>
            <label className="ac-line">
              {!confirm && (
                <input
                  type="checkbox"
                  autoFocus={issue === issues[0]}
                  checked={checked}
                  disabled={disabled || (!checked && ids.length >= 25)}
                  aria-label={'Include ' + recipientName(project, issue)}
                  onChange={() => setIds(checked ? ids.filter((id) => id !== issue.id) : [...ids, issue.id])}
                />
              )}
              <Owner project={project} issue={issue} />
            </label>
            {facts(different, row, false)}
          </section>
        )
      })}
    </div>
  )
}
