import { ChevronRight, Mail, SlidersHorizontal } from 'lucide-react'
import { unique } from '../records'
import type { Issue } from '../types'
import { OpenWorker } from './AgentRows'
import { Head, Missing } from './Panel'
import { TaskRow } from './TaskRows'
import { usePanel } from './context'
import { date } from './format'

export function EffortIssue({ issue }: { issue: Issue }) {
  const { p, snapshot, open } = usePanel()
  const worker = unique(p.workers, issue.worker)
  if (!worker || worker.archived || issue.closed || unique(p.issues, issue.id) !== issue) return <Missing />

  const duplicate = p.workers.some((w) => w !== worker && w.name.toLowerCase() === worker.name.toLowerCase())
  const account = worker.accountId ?? 'default'
  const accountName =
    unique(snapshot?.accounts ?? [], account)?.name ?? (account === 'default' ? 'Default' : account)
  const task = unique(p.tasks, issue.task)
  const message = unique(p.messages, issue.message)
  return (
    <>
      <Head
        icon={<SlidersHorizontal size={18} />}
        title={p.activityStale ? 'Last known effort hold' : 'Next turn on hold'}
        detail={p.name + ' · ' + (message ? 'Message' : 'Task') + ' created ' + date(issue.at)}
      />
      <div className="rd-body rd-issue">
        <div className="rd-inline rd-wrap">
          <OpenWorker id={worker.id} />
          <span className="rd-muted">
            {duplicate && (
              <>
                <bdi>{worker.id}</bdi> ·{' '}
              </>
            )}
            <bdi>{accountName}</bdi>
            {worker.nextSettings?.model && (
              <>
                {' '}
                · <bdi>{worker.nextSettings.model}</bdi>
              </>
            )}
          </span>
        </div>
        <div className="rd-stack rd-tight">
          <h3 className="rd-title">{issue.title}</h3>
          <p className="rd-copy">{issue.reason}</p>
        </div>
        {p.activityStale ? (
          <p className="rd-box rd-callout" role="status">
            Relay is reconnecting. Wait for the latest queue before changing settings.
          </p>
        ) : (
          <div className="rd-box">
            <p>
              Edit this agent’s model under <strong>Model, reasoning &amp; instructions</strong>. To review
              the team’s <strong>Role effort policy</strong>, open Project settings.
            </p>
            <p className="rd-muted">Queued work may start automatically when the hold clears.</p>
            <div className="rd-inline rd-wrap">
              <button
                type="button"
                className="rd-btn"
                onClick={() => open({ kind: 'worker', id: worker.id })}
              >
                Edit agent <ChevronRight size={14} />
              </button>
              <button
                type="button"
                className="rd-btn"
                onClick={() => open({ kind: 'settings', tab: 'project' })}
              >
                Project settings <ChevronRight size={14} />
              </button>
              <button
                type="button"
                className="rd-btn"
                onClick={() => open({ kind: 'settings', tab: 'account' })}
              >
                Connection <ChevronRight size={14} />
              </button>
            </div>
          </div>
        )}
        {task?.worker === worker.id && <TaskRow task={task} />}
        {message?.to === worker.id && (
          <button type="button" className="rd-row" onClick={() => open({ kind: 'message', id: message.id })}>
            <Mail size={16} />
            <span className="rd-fill">View message receipt</span>
            <ChevronRight size={14} />
          </button>
        )}
      </div>
    </>
  )
}
