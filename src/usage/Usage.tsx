import { useEffect, useState } from 'react'
import { ChartNoAxesColumn, Clock3, MessagesSquare, Network, PauseCircle, X } from 'lucide-react'
import { Avatar } from '../Avatar'
import type { Action, DetailProps, Project } from '../types'
import { LimitForm, type Limits } from './Limits'
import './usage.css'

type AgentUsage = {
  worker: string
  active: boolean
  turns: number
  elapsedMs: number
  startedAt?: number
  tokens?: number
  partial?: boolean
}
type Root = { root: string; task?: string; message?: string; turns: number; peer: number; total: number }
type Wait = Pick<Root, 'root' | 'task' | 'message'> & {
  worker: string
  kind: 'capacity' | 'turns' | 'peer'
  reason: string
}
export type UsageSnapshot = {
  limits: Limits
  workers: AgentUsage[]
  roots: Root[]
  waits: Wait[]
  since?: number
}
type TableProps = Pick<DetailProps, 'p' | 'open'> & { usage: UsageSnapshot }
const number = (n: number) => n.toLocaleString()
const count = (n: number, limit: number) => (
  <>
    {number(n)}
    {limit > 0 && <span className="usage-of"> / {number(limit)}</span>}
  </>
)

function duration(ms: number) {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return seconds + 's'
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? minutes + 'm ' + (seconds % 60) + 's'
    : Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm'
}

function Agents({ p, open, usage }: TableProps) {
  const [now, setNow] = useState(Date.now)
  const running = usage.workers.some((w) => w.startedAt != null)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  if (!usage.workers.length) return <p>Add an agent and start a task to track usage here.</p>
  return (
    <>
      <table aria-label="Usage by agent">
        <thead>
          <tr>
            <th>Agent</th>
            <th>Turns</th>
            <th>Elapsed</th>
            <th>Tokens</th>
          </tr>
        </thead>
        <tbody>
          {usage.workers.map(({ worker, active, turns, elapsedMs, startedAt, tokens, partial }) => {
            const w = p.workers.find((w) => w.id === worker)
            const elapsed = elapsedMs + (startedAt == null ? 0 : Math.max(0, now - startedAt))
            return (
              <tr key={worker}>
                <th scope="row">
                  <button
                    type="button"
                    className="usage-item"
                    disabled={!w}
                    onClick={() => open({ kind: 'thread', id: worker })}
                  >
                    <Avatar skin={w?.skin} size={23} />
                    <span title={w?.name}>
                      {w?.name ?? 'Unknown agent'}
                      {active && <small className="usage-live">Active</small>}
                      {w?.archived && <small>Archived</small>}
                    </span>
                  </button>
                </th>
                <td>{number(turns)}</td>
                <td>{!p.demo && (turns || elapsed) ? duration(elapsed) : '—'}</td>
                <td>
                  {p.demo || tokens == null ? '—' : number(tokens)}
                  {!p.demo && partial && tokens != null && <small>Partial</small>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!p.demo && (
        <p>
          Elapsed time covers observed turns in Relay. Tokens include only usage reported by Codex. A dash
          means no data.
        </p>
      )}
    </>
  )
}

function Origin({ p, open, item }: Pick<DetailProps, 'p' | 'open'> & { item: Root | Wait }) {
  const task = item.task && p.tasks.find((t) => t.id === item.task)
  const message = item.message && p.messages.find((m) => m.id === item.message)
  if (!task && !message) return <>Unlinked work</>
  const title = task ? task.title : message ? message.text : ''
  return (
    <button
      type="button"
      className="usage-item"
      onClick={() => open(task ? { kind: 'task', id: task.id } : { kind: 'message', id: item.message })}
    >
      {task ? <Network size={15} /> : <MessagesSquare size={15} />}
      <span title={title}>{title}</span>
    </button>
  )
}

function Budgets({ p, open, usage }: TableProps) {
  if (!usage.roots.length) return <p>Budgets appear here when a task or message starts a turn.</p>
  return (
    <>
      <table aria-label="Budgets by task or message">
        <thead>
          <tr>
            <th>Task or message</th>
            <th>Turns</th>
            <th>Peer turns</th>
            <th>Lifetime</th>
          </tr>
        </thead>
        <tbody>
          {usage.roots.map((root) => (
            <tr key={root.root}>
              <th scope="row">
                <Origin p={p} open={open} item={root} />
              </th>
              <td>{count(root.turns, usage.limits.turns)}</td>
              <td>{count(root.peer, usage.limits.peer)}</td>
              <td>{number(root.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Peer turns count toward both limits. Lifetime turns include earlier budgets.</p>
    </>
  )
}

function Waits({ p, open, usage, act }: TableProps & { act: Action }) {
  const [renewing, setRenewing] = useState<string>()
  const [error, setError] = useState('')
  const holds = new Map<string, Wait[]>()
  const capacity: Wait[] = []
  for (const wait of usage.waits) {
    if (wait.kind === 'capacity') capacity.push(wait)
    else holds.set(wait.root, [...(holds.get(wait.root) ?? []), wait])
  }
  const names = (waits: Wait[]) =>
    [...new Set(waits.map((wait) => wait.worker))]
      .map((id) => p.workers.find((w) => w.id === id)?.name ?? 'Unknown agent')
      .join(', ')
  const reasons = (waits: Wait[]) => [...new Set(waits.map((wait) => wait.reason))].join(' ')

  async function renew({ root, total }: Root) {
    setRenewing(root)
    setError('')
    try {
      await act('usageRenew', { root, total })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not renew budget.')
    } finally {
      setRenewing(undefined)
    }
  }

  return (
    <>
      {holds.size > 0 && (
        <section className="usage-holds">
          <h3 className="inline">
            <PauseCircle size={16} />
            Budget decision needed
          </h3>
          <p>
            Raise a project limit or reset both counts by renewing one budget.{' '}
            {p.paused ? 'Work stays queued until you resume.' : 'Queued work can start immediately.'}
          </p>
          {[...holds].map(([key, waits]) => {
            const root = usage.roots.find((x) => x.root === key)
            const limit = waits[0].kind === 'peer' ? 'peer' : 'turns'
            return (
              <div className="usage-hold" key={key}>
                <div>
                  <Origin p={p} open={open} item={root ?? waits[0]} />
                  <p>
                    {names(waits)} ·{' '}
                    {root ? (
                      <>
                        {limit === 'peer' ? 'Peer turns' : 'Turns'} {count(root[limit], usage.limits[limit])}
                      </>
                    ) : (
                      reasons(waits)
                    )}
                  </p>
                </div>
                {root && (
                  <button type="button" className="btn" disabled={!!renewing} onClick={() => renew(root)}>
                    {renewing === key ? 'Renewing…' : 'Renew budget'}
                  </button>
                )}
              </div>
            )
          })}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {capacity.length > 0 && (
        <div className="usage-capacity">
          <Clock3 size={15} />
          <p>
            <strong>Waiting for capacity</strong> · {names(capacity)}. {reasons(capacity)} Relay retries
            automatically{p.paused && ' after you resume the queue'}.
          </p>
        </div>
      )}
    </>
  )
}

export default function Usage({ p, act, open, close }: DetailProps) {
  const [budgets, setBudgets] = useState(false)
  const usage = (p as Project & { usage?: UsageSnapshot }).usage
  const workers = usage?.workers ?? []
  const active = workers.filter((w) => w.active).length
  const turns = workers.reduce((sum, w) => sum + w.turns, 0)
  const tokens =
    !p.demo && workers.some((w) => w.tokens != null)
      ? workers.reduce((sum, w) => sum + (w.tokens ?? 0), 0)
      : undefined
  const partial = workers.some((w) => w.partial || (w.turns > 0 && w.tokens == null))

  return (
    <div className="usage">
      <div className="usage-heading inline">
        <span>
          <ChartNoAxesColumn size={20} />
        </span>
        <div>
          <h2>Usage &amp; limits</h2>
          <p>
            {p.name}
            {p.demo && ' · Demo'}
            {p.paused && ' · Queue paused'}
          </p>
        </div>
        <button type="button" className="icon-btn" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {usage ? (
        <div className="usage-body">
          <section className="usage-monitor">
            <dl className="usage-stats">
              <div>
                <dt>Active now</dt>
                <dd>{count(active, usage.limits.concurrent)}</dd>
              </div>
              <div>
                <dt>Turns started</dt>
                <dd>{number(turns)}</dd>
              </div>
              <div>
                <dt>Tokens{tokens != null && partial && ' · Partial'}</dt>
                <dd>{tokens == null ? '—' : number(tokens)}</dd>
              </div>
            </dl>
            {p.demo ? (
              <p>
                Demo tasks use simulated slots. Only new starts count toward budgets. No Codex calls or
                tokens.
              </p>
            ) : (
              <p>Turns include unconfirmed start requests. Steering adds no turns.</p>
            )}
            <Waits p={p} open={open} usage={usage} act={act} />
            <div className="usage-switch">
              <div className="seg" role="group" aria-label="Show usage by">
                <button
                  type="button"
                  className={budgets ? '' : 'chosen'}
                  aria-pressed={!budgets}
                  onClick={() => setBudgets(false)}
                >
                  Agents
                </button>
                <button
                  type="button"
                  className={budgets ? 'chosen' : ''}
                  aria-pressed={budgets}
                  onClick={() => setBudgets(true)}
                >
                  Task budgets
                </button>
              </div>
              {usage.since != null && <small>Since {new Date(usage.since).toLocaleDateString()}</small>}
            </div>
            {budgets ? (
              <Budgets p={p} open={open} usage={usage} />
            ) : (
              <Agents p={p} open={open} usage={usage} />
            )}
          </section>
          <LimitForm limits={usage.limits} act={act} />
        </div>
      ) : (
        <p className="usage-monitor">Usage data is unavailable for this project.</p>
      )}
    </div>
  )
}
