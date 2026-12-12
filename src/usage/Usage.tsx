import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChartNoAxesColumn, X } from 'lucide-react'
import { Avatar } from '../Avatar'
import type { DetailProps, Project } from '../types'
import { LimitForm, type Limits } from './Limits'
import BudgetProgress, { BudgetSource } from './BudgetProgress'
import Waits from './Waits'
import { MissionBudgets } from './MissionBudgets'
import { budgetProgress } from './progress.mjs'
import Quota from './Quota'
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
  kind: 'capacity' | 'turns' | 'peer' | 'mission'
  mission?: string
  workRoot?: string
  turnLimit?: number
  reason: string
}
export type UsageSnapshot = {
  limits: Limits
  missions?: { id: string; goal: string; total: number; turnLimit: number }[]
  workers: AgentUsage[]
  roots: Root[]
  waits: Wait[]
  since?: number
}
export type ProgressRow = {
  root: Root
  task?: Project['tasks'][number]
  message?: Project['messages'][number]
  owner?: Project['workers'][number]
  active: boolean
  near: boolean
  atLimit: boolean
  held: boolean
  highlight: boolean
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

function Budgets({ rows, open, usage }: Omit<TableProps, 'p'> & { rows: ProgressRow[] }) {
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
          {rows.map((row) => (
            <tr key={row.root.root}>
              <th scope="row">
                <BudgetSource row={row} open={open} ledger />
              </th>
              <td>{count(row.root.turns, usage.limits.turns)}</td>
              <td>{count(row.root.peer, usage.limits.peer)}</td>
              <td>{number(row.root.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Peer turns count toward both limits. Lifetime turns include earlier budgets.</p>
    </>
  )
}

export default function Usage({ p, act, open, close, snapshot, panel }: DetailProps) {
  const [budgets, setBudgets] = useState(false)
  const usage = (p as Project & { usage?: UsageSnapshot }).usage
  const rows = usage ? budgetProgress(p, usage) : []
  const target = panel.id?.startsWith('budget:') ? panel.id.slice('budget:'.length) : undefined
  const budgetButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!budgets) return
    budgetButton.current?.focus({ preventScroll: true })
    budgetButton.current?.scrollIntoView({ block: 'start' })
  }, [budgets])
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
            <MissionBudgets missions={usage.missions} open={open} />
            <Waits p={p} open={open} usage={usage} act={act} rows={rows} target={target} />
            {!budgets && (
              <BudgetProgress
                rows={rows.filter((row) => row.highlight)}
                limits={usage.limits}
                open={open}
                showAll={() => setBudgets(true)}
              />
            )}
            {!p.demo && <Quota key={`${p.id}:${snapshot?.online}:${snapshot?.signedIn}`} act={act} />}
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
                  ref={budgetButton}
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
              <Budgets rows={rows} open={open} usage={usage} />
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
