import { deliveryConnections } from '../messageWait'
import { useMemo, useRef, useState } from 'react'
import { ChevronDown, MessagesSquare } from 'lucide-react'
import { date } from '../details/format'
import { statuses } from '../model'
import type { DetailProps } from '../types'
import type { Stage } from './Flow'
import { missionConversation } from './MissionConversationData'
import MissionQuestion from './MissionQuestion'
import './MissionConversation.css'

type Props = Pick<DetailProps, 'p' | 'open' | 'act' | 'snapshot'> & { run: string; stages: Stage[] }
const excerpt = (text: string) => (text.length > 160 ? text.slice(0, 160).trimEnd() + '…' : text)

export default function MissionConversation({ p, run, stages, open, act, snapshot }: Props) {
  const [expanded, setExpanded] = useState<boolean>()
  const button = useRef<HTMLButtonElement>(null)
  const connection = useMemo(
    () => (expanded && snapshot ? deliveryConnections(p, snapshot) : undefined),
    [p, snapshot, expanded],
  )
  const groups = useMemo(() => (expanded ? missionConversation(p, run) : undefined), [p, run, expanded])
  return (
    <div
      className="ms-conversation"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return
        event.preventDefault()
        setExpanded(false)
        button.current?.focus()
      }}
    >
      <button
        type="button"
        className="ms-row"
        ref={button}
        aria-expanded={!!expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <MessagesSquare size={15} aria-hidden />
        <strong className="ms-fill">Mission conversation</strong>
        <ChevronDown size={15} aria-hidden />
      </button>
      <section hidden={!expanded} aria-label="Mission conversation">
        {expanded !== undefined && !p.demo && (
          <MissionQuestion
            p={p}
            snapshot={snapshot}
            run={run}
            act={act}
            open={open}
            stages={stages}
            available={(id) => !!groups?.has(id)}
          />
        )}
        {groups &&
          stages.map((stage, i) => {
            const group = groups.get(stage.id)
            if (!group)
              return (
                <p key={i} className="ms-muted">
                  Stage {i + 1} · Task unavailable
                </p>
              )
            const { owner, task, reports, entries } = group
            const latest = entries.find((entry) => entry.message.kind === 'handoff')
            const wait = task.status !== 'completed' && task.status !== 'cancelled' && stage.hint
            return (
              <article key={task.id}>
                <button
                  type="button"
                  className="ms-thread-stage"
                  onClick={() => open({ kind: 'task', id: task.id })}
                >
                  <strong>
                    Stage {i + 1} · <bdi>{owner}</bdi> · {statuses[task.status]}
                  </strong>
                  <span>{excerpt(task.title)}</span>
                  {stage.queuePaused && <span className="ms-warning">Agent queue paused</span>}
                  {wait && <span className="ms-muted">{excerpt(wait)}</span>}
                </button>
                {reports && (
                  <>
                    {reports.phase && <p className="ms-muted">{reports.phase}</p>}
                    {reports.rows.map((row) => (
                      <button key={row.task.id} type="button" onClick={() => open(row.panel)}>
                        <strong>
                          {row.task.status === 'completed' ? 'Lead report' : 'Subtask'} ·{' '}
                          <bdi>{row.owner}</bdi> → <bdi>{owner}</bdi>
                        </strong>
                        <span>
                          {statuses[row.task.status]} · {excerpt(row.task.title)}
                        </span>
                        {row.task.status === 'completed' && row.task.result && (
                          <span className="ms-muted">{excerpt(row.task.result)}</span>
                        )}
                      </button>
                    ))}
                  </>
                )}
                {!entries.length && !reports?.rows.length && (
                  <p className="ms-muted">No linked messages or reports yet.</p>
                )}
                {entries.map((entry) => {
                  const { message, from, to, kind, receipt } = entry
                  return (
                    <button
                      key={message.id}
                      type="button"
                      onClick={() => open({ kind: 'message', id: message.id })}
                    >
                      <span className="ms-thread-line">
                        <strong>
                          <bdi>{from}</bdi> → <bdi>{to}</bdi>
                        </strong>
                        <span className={message.failed && !message.dismissed ? 'ms-warning' : 'ms-muted'}>
                          {[receipt, connection?.(message)?.label].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span>
                        <b>{entry === latest ? 'Latest handoff' : kind}</b> · {excerpt(message.text)}
                      </span>
                      {message.missionQuestion === run && message.state === 'acted' && message.result && (
                        <span>
                          <b>{message.actedByUser ? 'Answer recorded by you' : 'Reply'}</b> ·{' '}
                          {excerpt(message.result)}
                        </span>
                      )}
                      {message.kind === 'handoff' && message.remaining && (
                        <span className="ms-muted">Remaining · {excerpt(message.remaining)}</span>
                      )}
                      {Number.isFinite(message.at) && <span className="ms-muted">{date(message.at)}</span>}
                    </button>
                  )
                })}
              </article>
            )
          })}
      </section>
    </div>
  )
}
