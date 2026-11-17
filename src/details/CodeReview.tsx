import { useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Copy,
  FileDiff,
  GitBranch,
  GitCompare,
  RefreshCw,
} from 'lucide-react'
import type { Project, Task } from '../types'
import { taskMissionNames } from '../missions/taskMissionNames'
import { usePanel } from './context'
import { IntegrateCommit } from './IntegrateCommit'
import { matchesMove, MoveInspection, type CommitEvidence } from './MoveInspection'
import { Head, Missing } from './Panel'
import './code-review.css'

const labels = {
  present: 'Present',
  missing: 'Missing commit',
  changed: 'Files changed',
  dirty: 'Uncommitted changes',
  unverifiable: 'Unverifiable',
}

type Item = CommitEvidence & {
  task: string
  status: keyof typeof labels
  reason: string
}
type Target = {
  project: boolean
  workers: string[]
  dependents: string[]
  branch?: string
  revision?: string
  items: Item[]
}
type Review = {
  project: string
  task: string
  view: 'targets' | 'requirements'
  targets: Target[]
  partial: boolean
  note?: string
}

function unique<T extends { id: string }>(rows: T[], id?: string) {
  const matches = rows.filter((row) => row.id === id)
  return id && matches.length === 1 ? matches[0] : undefined
}

const commit = (value?: string): value is string => !!value && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)

const receives = (t: Task, producer: Task) =>
  t.codeDeps?.includes(producer.id) && (t.status === 'waiting' || t.status === 'queued')

// Invalidate reads on changes to the assignment, its code edges or either
// checkout. Unrelated chat and status updates must not poll local Git.
function scope(p: Project, task: Task, view: Review['view']) {
  const related = p.tasks.filter(
    (t) => t === task || (view === 'requirements' ? task.codeDeps?.includes(t.id) : receives(t, task)),
  )
  const owners = new Set(related.map((t) => t.worker))
  const paths = new Set(p.workers.filter((w) => owners.has(w.id)).map((w) => w.cwd || p.cwd))
  if (view === 'targets') paths.add(p.cwd)
  return JSON.stringify([
    p.cwd,
    p.branch,
    related.map((t) => [
      t.id,
      t.worker,
      t.assignmentVersion,
      t.status,
      t.review,
      t.codeDeps,
      t.moveCommit,
      t.attempts?.map((a) => [a.id, a.worker, a.cwd, a.status, a.turn, a.concurrent, a.before, a.after]),
    ]),
    p.workers
      .filter((w) => owners.has(w.id) || (w.run && paths.has(w.cwd || p.cwd)))
      .map((w) => [w.id, w.cwd, w.branch, w.archived, w.run?.key]),
  ])
}

function matches(p: Project, task: Task, view: Review['view'], result: Review) {
  if (
    result?.project !== p.id ||
    result.task !== task.id ||
    result.view !== view ||
    !Array.isArray(result.targets) ||
    (view === 'requirements' && result.targets.length !== 1)
  )
    return false
  const expected = new Set(view === 'targets' ? [task.id] : task.codeDeps)
  const move = view === 'requirements' && !!task.moveCommit
  if (move) expected.add(task.id)
  // The client can already be behind when the read starts. Checking only
  // the returned edges would accept a complete response missing a destination.
  const dependents = new Set(view === 'targets' ? p.tasks.filter((t) => receives(t, task)) : [])
  if (view === 'targets' && !result.partial && !result.targets.length) return false
  const valid = result.targets.every((target, index) => {
    if (!Array.isArray(target?.items) || !Array.isArray(target.workers) || !Array.isArray(target.dependents))
      return false
    if (view === 'requirements') {
      if (
        target.dependents.length !== 1 ||
        target.workers.length !== 1 ||
        target.dependents[0] !== task.id ||
        target.workers[0] !== task.worker
      )
        return false
    } else {
      if (!result.partial && target.project !== (index === 0)) return false
      const owners = new Set<string>()
      for (const id of target.dependents) {
        const receiving = unique(p.tasks, id)
        if (!receiving || !dependents.delete(receiving)) return false
        owners.add(receiving.worker)
      }
      if (target.workers.some((id) => !owners.delete(id)) || owners.size) return false
    }
    const paths = new Set<string | undefined>()
    for (const id of target.workers) {
      const worker = unique(p.workers, id)
      if (worker && target.project !== ((worker.cwd || p.cwd) === p.cwd)) return false
      if (worker) paths.add(worker.cwd || p.cwd)
    }
    if (paths.size > 1) return false
    if (move && !target.items.some((item) => item.task === task.id)) return false
    if (!result.partial && target.items.length !== expected.size) return false
    const pending = new Set(expected)
    return target.items.every((item) => {
      if (!pending.delete(item.task) || !Object.hasOwn(labels, item.status)) return false
      if (move && item.task === task.id)
        return (
          commit(item.revision) &&
          commit(item.base) &&
          matchesMove(task, item) &&
          (item.status !== 'present' ||
            (commit(target.revision) &&
              !item.differences?.length &&
              (!target.branch || target.branch === task.moveCommit?.branch)))
        )
      if (item.move) return false
      const source = unique(p.tasks, item.task)
      const attempt = source?.attempts?.at(-1)
      return (
        (!item.worker || item.worker === source?.worker) &&
        (!item.attempt || item.attempt === attempt?.id) &&
        (!item.revision || (commit(item.revision) && item.revision === attempt?.after?.revision))
      )
    })
  })
  return valid && (result.partial || dependents.size === 0)
}

function useReview(task: Task, view: Review['view']) {
  const { p, act } = usePanel()
  const api = useRef(act)
  api.current = act
  const key = scope(p, task, view)
  const [request, setRequest] = useState<{ key: string } | null>({ key })
  const [read, setRead] = useState<{ data?: Review; error?: string }>()
  const stale = request?.key !== key
  useEffect(() => {
    if (stale) {
      setRequest(null)
      return
    }
    let active = true
    async function inspect() {
      try {
        const data: Review = await api.current('reviewIntegration', { task: task.id, view })
        if (active) setRead(data ? { data } : { error: 'No inspection was returned. Refresh to try again.' })
      } catch (e) {
        if (active) setRead({ error: e instanceof Error ? e.message : 'Could not inspect this checkout.' })
      }
    }
    void inspect()
    return () => {
      active = false
    }
  }, [request, stale, task.id, view])

  function refresh() {
    setRead(undefined)
    setRequest({ key })
  }
  if (stale || (read?.data && !matches(p, task, view, read.data)))
    return {
      refresh,
      error: 'The work changed or no longer matches this inspection. Refresh to check again.',
    }
  return { refresh, ...read }
}

function State({ item }: { item: Item }) {
  const Icon = item.status === 'present' ? CircleCheck : CircleAlert
  return (
    <span className={'cr-status ' + (item.status === 'present' ? 'rd-success' : 'rd-callout')}>
      <Icon size={14} />
      {labels[item.status]}
    </span>
  )
}

function Revision({ value }: { value: string }) {
  const [message, setMessage] = useState('')
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setMessage('Copied')
    } catch {
      setMessage('Copy unavailable. Select the commit ID to copy it manually.')
    }
  }
  return (
    <div>
      <div className="rd-inline">
        <code dir="ltr">{value}</code>
        <button
          type="button"
          className="rd-icon"
          aria-label={'Copy recorded commit ' + value.slice(0, 12)}
          title="Copy recorded commit"
          onClick={copy}
        >
          {message === 'Copied' ? <Check size={15} /> : <Copy size={15} />}
        </button>
      </div>
      <span role="status" className="rd-muted">
        {message}
      </span>
    </div>
  )
}

function Recorded({ item }: { item?: Item }) {
  const { p, open } = usePanel()
  if (!item || !commit(item.revision) || !item.attempt) return null
  const source = unique(p.tasks, item.task)
  const owner = unique(p.workers, item.worker)
  const attempt = unique(source?.attempts || [], item.attempt)
  if (
    !source ||
    !owner ||
    !attempt ||
    attempt.worker !== owner.id ||
    attempt.status !== 'completed' ||
    attempt.after?.revision !== item.revision
  )
    return null
  const compare =
    commit(item.base) &&
    item.revision !== item.base &&
    attempt.cwd === (owner.cwd || p.cwd) &&
    source.attempts?.some(
      (a) => a.before?.revision === item.base && a.worker === owner.id && a.cwd === attempt.cwd,
    )
  const receipt = p.issues.filter(
    (i) =>
      i.kind === 'review' &&
      i.closed === 'Accept result' &&
      i.task === source.id &&
      i.worker === owner.id &&
      i.acceptance?.attempt === item.attempt &&
      i.acceptance?.revision === item.revision,
  )
  return (
    <details className="cr-recorded">
      <summary>
        Recorded commit <code>{item.revision.slice(0, 12)}</code>
      </summary>
      <div className="rd-stack rd-tight">
        <span>
          {owner.name} · Run {source.attempts?.length} ·{' '}
          <bdi>{attempt.after.branch || 'Branch unavailable'}</bdi>
        </span>
        <bdi>{attempt.cwd}</bdi>
        <Revision key={item.revision} value={item.revision} />
        {compare && (
          <>
            <span>
              Base <code dir="ltr">{item.base}</code>
            </span>
            <button
              type="button"
              className="rd-link"
              onClick={() =>
                open({ kind: 'git', worker: owner.id, source: item.base, target: item.revision })
              }
            >
              <FileDiff size={14} /> Compare recorded commits
            </button>
          </>
        )}
        {receipt.length === 1 && unique(p.issues, receipt[0].id) ? (
          <button
            type="button"
            className="rd-link"
            onClick={() => open({ kind: 'issue', id: receipt[0].id })}
          >
            View review receipt <ChevronRight size={14} />
          </button>
        ) : source.review ? (
          <span>No matching review receipt for this commit.</span>
        ) : null}
      </div>
    </details>
  )
}

function TaskLink({ id, names }: { id: string; names: Map<string, string> }) {
  const { p, open } = usePanel()
  const task = unique(p.tasks, id)
  const owner = unique(p.workers, task?.worker)
  return task ? (
    <button type="button" className="cr-task" onClick={() => open({ kind: 'task', id })}>
      <span className="rd-fill">
        <span className="rd-name">{task.title}</span>
        <span className="rd-muted">
          {[owner?.name || 'Agent unavailable', names.get(id), task.status, '#' + id.slice(0, 8)]
            .filter(Boolean)
            .join(' · ')}
        </span>
      </span>
      <ChevronRight size={14} />
    </button>
  ) : (
    <span>Task unavailable · #{id}</span>
  )
}

function Checkout({
  task,
  target,
  producer,
  names,
}: {
  task: Task
  target: Target
  producer: boolean
  names: Map<string, string>
}) {
  const { p } = usePanel()
  const workers = target.workers.map((id) => unique(p.workers, id))
  const paths = new Set(workers.map((w) => w?.cwd))
  const path = target.project ? p.cwd : paths.size === 1 ? workers[0]?.cwd : undefined
  const item = producer && target.items[0]
  const owners = workers.map((w) => w?.name || 'Agent unavailable').join(', ')
  return (
    <section className="cr-checkout">
      <div className="cr-target rd-stack rd-tight">
        <div className="rd-inline rd-wrap rd-space">
          <h3>{target.project ? 'Project checkout' : 'Agent checkout'}</h3>
          {item && <State item={item} />}
        </div>
        <div className="rd-muted">
          {owners && <span>{owners} · </span>}
          <bdi>{path || 'Path unavailable'}</bdi>
        </div>
        <div className="rd-inline rd-wrap">
          <GitBranch size={14} />
          <bdi>{target.branch || 'Branch unavailable'}</bdi>
          {commit(target.revision) && <code dir="ltr">{target.revision}</code>}
        </div>
        {item && <p>{item.reason}</p>}
      </div>
      {producer
        ? target.dependents.map((id) => (
            <div key={id}>
              <TaskLink id={id} names={names} />
            </div>
          ))
        : target.items.map((row) => (
            <div key={row.task} className="rd-stack rd-tight">
              <div className="rd-inline rd-space rd-wrap">
                {row.move ? <strong>Reassignment commit</strong> : <TaskLink id={row.task} names={names} />}
                <State item={row} />
              </div>
              <p>{row.reason}</p>
              {row.move ? (
                <>
                  <Revision key={row.revision} value={row.revision!} />
                  <MoveInspection task={task} differences={row.differences} />
                </>
              ) : (
                <Recorded item={row} />
              )}
              {!task.moveCommit &&
                row.status === 'missing' &&
                row.attempt &&
                commit(row.base) &&
                commit(row.revision) &&
                target.branch &&
                commit(target.revision) && (
                  <IntegrateCommit
                    key={JSON.stringify([
                      task.id,
                      row.attempt,
                      row.base,
                      row.revision,
                      target.branch,
                      target.revision,
                    ])}
                    base={row.base}
                    request={{
                      task: task.id,
                      producer: row.task,
                      attempt: row.attempt,
                      sourceRevision: row.revision,
                      branch: target.branch,
                      revision: target.revision,
                    }}
                  />
                )}
            </div>
          ))}
    </section>
  )
}

function Inspection({ task, view }: { task: Task; view: Review['view'] }) {
  const { p } = usePanel()
  const { data, error, refresh } = useReview(task, view)
  const producer = view === 'targets'
  const names = taskMissionNames(p)
  const loading = !data && !error
  const items = data?.targets.flatMap((t) => t.items) || []
  return (
    <>
      <Head
        icon={<GitCompare size={18} />}
        title={producer ? 'Code destinations' : 'Code prerequisites'}
        detail={p.name}
        actions={
          <button
            className="rd-icon"
            type="button"
            title="Refresh inspection"
            aria-label="Refresh inspection"
            aria-disabled={loading}
            onClick={loading ? undefined : refresh}
          >
            <RefreshCw size={16} />
          </button>
        }
      />
      <div className="rd-body cr-body">
        <div className="rd-stack rd-tight">
          <h3>{task.title}</h3>
          <p className="rd-muted">
            Inspection is read-only. Refresh after Git changes.
            {!producer &&
              !task.moveCommit &&
              ' Preview missing commits before approving a local fast-forward.'}
          </p>
          {producer && <Recorded item={data?.targets[0]?.items[0]} />}
        </div>
        <p role="status" className={loading ? '' : 'cr-live'}>
          {loading
            ? 'Inspecting code prerequisites…'
            : data && items.length > 0
              ? 'Inspection returned. Present in ' +
                items.filter((i) => i.status === 'present').length +
                ' of ' +
                items.length +
                ' comparisons.'
              : ''}
        </p>
        {error && (
          <p role="alert" className="rd-box rd-callout">
            {error}
          </p>
        )}
        {data && (
          <>
            {(data.partial || data.note) && (
              <p role="status" className="rd-box rd-callout">
                {data.partial && <strong>Partial inspection</strong>}
                {data.note}
              </p>
            )}
            {!data.targets.length && <p role="status">No checkout available for inspection.</p>}
            {data.targets.map((target, i) => (
              <Checkout key={i} task={task} target={target} producer={producer} names={names} />
            ))}
          </>
        )}
      </div>
    </>
  )
}

export function CodeReview() {
  const { p, panel } = usePanel()
  const task = unique(p.tasks, panel.id)
  const view = panel.tab === 'producer' ? 'targets' : panel.tab === 'consumer' ? 'requirements' : undefined
  if (!task || p.demo || !view) return <Missing />
  return <Inspection key={JSON.stringify([p.id, task.id, view])} task={task} view={view} />
}
