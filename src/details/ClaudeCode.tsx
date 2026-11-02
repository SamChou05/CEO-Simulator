import { useState } from 'react'
import { TaskChecks } from '../checks/TaskChecks'
import type { Issue, Task, Worker } from '../types'
import { useIntentKey } from '../useIntentKey'
import { threadAccount } from './AccountSelect'
import { usePanel } from './context'
import './ClaudeCode.css'

type Source = {
  review: string
  owner: string
  account: string
  title: string
  dirty: boolean
  continuing: boolean
  base: { branch: string; revision: string }
  files: { path: string; text: string }[]
}
type Patch = {
  review: string
  summary: string
  target: { branch: string; cwd: string }
  changes: {
    path: string
    text: string
    edits: { before: string; after: string; start: number; line: number }[]
  }[]
}

function usePreview<T>() {
  const { act, busy } = usePanel()
  const [preview, setPreview] = useState<T>()
  const [reading, setReading] = useState(false)
  const [error, setError] = useState('')
  async function read(type: string, fields: Record<string, unknown>) {
    if (busy || reading) return
    setReading(true)
    setPreview(undefined)
    setError('')
    try {
      setPreview(await act(type, fields))
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not prepare a preview.')
    } finally {
      setReading(false)
    }
  }
  return {
    preview,
    clear: () => setPreview(undefined),
    read,
    disabled: busy || reading,
    notice: reading ? (
      <span role="status">Reading the committed files…</span>
    ) : error ? (
      <span className="rd-warn" role="alert">
        {error}
      </span>
    ) : null,
  }
}

export function ClaudeCode({ worker }: { worker: Worker }) {
  const scope = usePanel()
  const { p, run, open } = scope
  const account = threadAccount(scope, worker)
  const { keyFor } = useIntentKey()
  const [source, choose] = useState('')
  const [goal, ask] = useState('')
  const [paths, pick] = useState('')
  const { preview, clear, read, disabled, notice } = usePreview<Source>()
  const files = paths
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  const history = p.tasks.filter((t) => t.worker === worker.id)
  if (
    !worker.missionVersion ||
    account.problem ||
    !p.cwd ||
    history.some((t) => !t.claudePatch || !['completed', 'cancelled'].includes(t.status))
  )
    return null
  const sources = p.issues.filter((i) => i.closed && i.claudeChange)
  const ready = preview && preview.owner === worker.missionVersion && preview.account === worker.accountId
  return (
    <details className="rd-box rd-code-proposal">
      <summary>Propose code changes</summary>
      <div className="rd-stack">
        <p className="rd-muted">
          Review up to six committed text files before sending them to Claude. You decide whether to create a
          branch and run checks.
        </p>
        {!!sources.length && (
          <label className="rd-field">
            Source branch
            <select
              disabled={disabled}
              value={source}
              onChange={(e) => {
                choose(e.target.value)
                clear()
              }}
            >
              <option value="">Current project branch</option>
              {sources.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.claudeChange?.branch} · {i.claudeChange?.revision.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="rd-field">
          Goal
          <textarea
            value={goal}
            disabled={disabled}
            rows={2}
            maxLength={500}
            onChange={(e) => {
              ask(e.target.value)
              clear()
            }}
          />
        </label>
        <label className="rd-field">
          Relative file paths, one per line
          <textarea
            value={paths}
            disabled={disabled}
            rows={3}
            spellCheck={false}
            placeholder="src/example.ts"
            onChange={(e) => {
              pick(e.target.value)
              clear()
            }}
          />
        </label>
        <button
          type="button"
          className="rd-btn"
          disabled={disabled || !goal.trim() || files.length < 1 || files.length > 6}
          onClick={() =>
            void read('previewClaudeCode', {
              worker: worker.id,
              title: goal.trim(),
              paths: files,
              source: source || undefined,
            })
          }
        >
          Review files
        </button>
        {notice}
        {ready && (
          <>
            <strong>
              {preview.base.branch} · {preview.base.revision.slice(0, 8)}
            </strong>
            {preview.dirty && (
              <p className="rd-warn">
                The source has local changes. Only the committed versions below will be used.
              </p>
            )}
            {preview.files.map((f) => (
              <div className="rd-stack rd-tight" key={f.path}>
                <strong>{f.path}</strong>
                <pre>{f.text}</pre>
              </div>
            ))}
            <p>
              {account.name} · {worker.model} · {worker.effort}
            </p>
            <p className="rd-muted">
              {preview.continuing
                ? 'Continues this Claude conversation. '
                : 'Starts a fresh Claude conversation. '}
              Only the goal and files above go with Relay’s edit instructions. Check for secrets before
              sending. API charges may apply.
            </p>
            <button
              type="button"
              className="rd-primary"
              disabled={disabled}
              onClick={() => {
                const fields = {
                  worker: worker.id,
                  title: preview.title,
                  expectedTaskOwner: preview.owner,
                  review: true,
                  claudePatch: preview.review,
                }
                void run('task', { ...fields, key: keyFor(fields) }, (id) => open({ kind: 'task', id }))
              }}
            >
              Send files to Claude
            </button>
          </>
        )}
      </div>
    </details>
  )
}

export function CodeBranch({ issue }: { issue: Issue }) {
  const branch = issue.claudeChange
  if (!branch) return null
  return (
    <div className="rd-stack rd-tight rd-code-proposal">
      <strong>Reviewed branch · {branch.branch}</strong>
      <code>{branch.revision}</code>
      <code>{branch.cwd}</code>
      <span>{branch.paths.join(', ')}</span>
      <p className="rd-muted">Relay created this local worktree. The project branch is unchanged.</p>
    </div>
  )
}

export function ClaudePatch({ task, issue }: { task: Task; issue: Issue }) {
  const { p, act, busy, run } = usePanel()
  const { keyFor } = useIntentKey()
  const { preview, read, disabled, notice } = usePreview<Patch>()
  const attempt = task.attempts?.at(-1)
  const base = task.claudePatch?.base
  if (!attempt || !base || attempt.provider !== 'claude' || issue.closed || issue.result !== task.result)
    return <p className="rd-warn">Proposal unavailable.</p>
  const target = { issue: issue.id, attempt: attempt.id }
  if (issue.claudeChange)
    return (
      <>
        <CodeBranch issue={issue} />
        <TaskChecks
          p={p}
          task={task}
          final={{ issue, attempt, busy: busy || !!p.activityStale || !!p.storageHold }}
          act={async (type, data) => {
            if (type === 'checkPreview') return act(type, data)
            if (!(await run(type, data))) throw new Error('Check request unconfirmed. Review the latest run.')
          }}
        />
        <p className="rd-muted">
          To revise the code, accept this result or cancel the task. Choose this branch under Propose code
          changes in the agent’s thread.
        </p>
      </>
    )
  return (
    <div className="rd-stack rd-code-proposal">
      <strong>
        Proposed edits · {base.branch} · {base.revision.slice(0, 8)}
      </strong>
      <p className="rd-muted">
        Accepting the report alone closes this proposal without writing files. Review and create a branch here
        first to keep the changes.
      </p>
      <button
        type="button"
        className="rd-btn"
        disabled={disabled}
        onClick={() => void read('previewClaudePatch', target)}
      >
        Review proposed edits
      </button>
      {notice}
      {preview && (
        <>
          <p>{preview.summary}</p>
          {preview.changes.map((file) => (
            <div key={file.path} className="rd-stack rd-tight">
              <strong>{file.path}</strong>
              {file.edits.map((edit) => (
                <div key={edit.start}>
                  <span>Remove · line {edit.line}</span>
                  <pre className="rd-code-remove">{edit.before}</pre>
                  <span>{edit.after ? 'Replace with' : 'Delete selection'}</span>
                  {edit.after && <pre className="rd-code-add">{edit.after}</pre>}
                </div>
              ))}
              <details>
                <summary>Resulting file</summary>
                <pre>{file.text}</pre>
              </details>
            </div>
          ))}
          <p>
            Commit these edits on <strong>{preview.target.branch}</strong> in a separate local worktree.
          </p>
          <code>{preview.target.cwd}</code>
          <button
            type="button"
            className="rd-primary"
            disabled={disabled}
            onClick={() => {
              const fields = { ...target, review: preview.review }
              void run('applyClaudePatch', { ...fields, key: keyFor(fields) })
            }}
          >
            Create reviewed branch
          </button>
        </>
      )}
    </div>
  )
}
