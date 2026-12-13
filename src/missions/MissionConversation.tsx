import { deliveryConnections } from '../messageWait'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, MessagesSquare } from 'lucide-react'
import { date } from '../details/format'
import { statuses } from '../model'
import type { DetailProps } from '../types'
import type { Stage } from './Flow'
import { missionConversation, type Entry } from './MissionConversationData'
import MissionQuestion from './MissionQuestion'
import './MissionConversation.css'

type Props = Pick<DetailProps, 'p' | 'open' | 'act' | 'snapshot'> & { run: string; stages: Stage[] }
const excerpt = (text: string) => (text.length > 160 ? text.slice(0, 160).trimEnd() + '…' : text)

const pageSize = 40

// Classify once per snapshot. Tab navigation and paging use only the
// current slice and the outstanding rows, even with years of history.
function overview(groups: ReturnType<typeof missionConversation>) {
  const active = Array.from(groups.values()).filter(({ entries }) => entries.length)
  const total = active.reduce((n, group) => n + group.entries.length, 0)
  if (total <= pageSize) return
  const limit = Math.max(2, Math.floor(pageSize / active.length))
  const windows = new Map<string, { pinned: number[]; latest?: Entry }>()
  const positions = new Map<string, number>()
  const first: { sent?: Entry; reply?: Entry; question?: Entry; delivery?: Entry } = {}
  for (const { entries, task } of active) {
    const pinned: number[] = []
    const latest = entries.find((entry) => entry.message.kind === 'handoff')
    windows.set(task.id, { pinned, latest })
    entries.forEach((entry, i) => {
      positions.set(entry.message.id, i)
      if (entry.pending || entry === latest) pinned.push(i)
      if (entry.pending) first[entry.pending] ??= entry
      if (entry.pending === 'reply' && entry.message.state === 'sent') first.sent ??= entry
    })
  }
  const target = first.sent ?? first.reply ?? first.question ?? first.delivery
  return { total, limit, target, windows, positions }
}

function page(entries: Entry[], limit: number, pinned: number[] = [], focus = -1) {
  if (entries.length <= limit) return { shown: entries, next: entries.length }
  const shown = entries.slice(0, limit)
  const extras = pinned.filter((i) => i >= limit)
  // A new message or a resolved hold must not remove a focused receipt.
  if (focus >= limit && !extras.includes(focus)) {
    extras.push(focus)
    extras.sort((a, b) => a - b)
  }
  let next = limit
  for (const i of extras) {
    if (i === next) next++
    shown.push(entries[i])
  }
  return { shown, next }
}

export default function MissionConversation({ p, run, stages, open, act, snapshot }: Props) {
  const [expanded, setExpanded] = useState<boolean>()
  const button = useRef<HTMLButtonElement>(null)
  const jump = useRef<HTMLButtonElement>(null)
  const [history, update] = useState<{ limits: Map<string, number>; reveal?: string }>({ limits: new Map() })
  const [focused, keep] = useState<{ task: string; id: string }>()
  const reveal = useRef<HTMLButtonElement>(null)
  // Move to the first newly revealed receipt only after explicit paging.
  useLayoutEffect(() => {
    reveal.current?.focus()
  }, [history])
  const connection = useMemo(
    () => (expanded && snapshot ? deliveryConnections(p, snapshot) : undefined),
    [p, snapshot, expanded],
  )
  const groups = useMemo(() => (expanded ? missionConversation(p, run) : undefined), [p, run, expanded])
  const summary = useMemo(() => groups && overview(groups), [groups])
  const target = summary?.target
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
        {summary && (
          <div className="ms-history-summary">
            <span className="ms-muted">{summary.total} messages</span>
            {target && (
              <button
                type="button"
                className="ms-link"
                key={target.message.id}
                onClick={() => jump.current?.focus()}
              >
                Jump to pending {target.pending}
              </button>
            )}
          </div>
        )}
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
            const window = summary?.windows.get(task.id)
            const latest = window ? window.latest : entries.find((entry) => entry.message.kind === 'handoff')
            const limit = history.limits.get(task.id) ?? summary?.limit ?? pageSize
            const { shown, next } = page(
              entries,
              limit,
              window?.pinned,
              focused?.task === task.id ? summary?.positions.get(focused.id) : undefined,
            )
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
                {shown.map((entry) => {
                  const { message, from, to, kind, receipt } = entry
                  return (
                    <button
                      key={message.id}
                      ref={entry === target ? jump : history.reveal === message.id ? reveal : undefined}
                      onFocus={() => keep({ task: task.id, id: message.id })}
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
                {next < entries.length && (
                  <button
                    type="button"
                    className="ms-link"
                    onClick={() => {
                      update({
                        reveal: entries[next].message.id,
                        limits: new Map(history.limits).set(task.id, next + pageSize),
                      })
                    }}
                  >
                    Show more for stage {i + 1} · {shown.length} of {entries.length} messages shown
                  </button>
                )}
              </article>
            )
          })}
      </section>
    </div>
  )
}
