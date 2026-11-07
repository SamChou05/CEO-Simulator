import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChartNoAxesColumn, ChevronRight, X } from 'lucide-react'
import { Avatar } from '../Avatar'
import { accountUsage } from '../../server/accounts/usage.mjs'
import type { MissionProject } from '../missions/plan'
import { TokenCategories, tokenMix } from './TokenMix'
import { TokenPrices } from './TokenPrices'
import type { DetailProps, Project, TokenBreakdown } from '../types'
import { LimitForm, type Limits } from './Limits'
import BudgetProgress, { BudgetSource } from './BudgetProgress'
import Waits from './Waits'
import { MissionBudgets } from './MissionBudgets'
import { projectRuns, TurnSources } from './TurnSources'
import { budgetProgress } from './progress.mjs'
import AccountUsage from './AccountUsage'
import CrossAccountUsage from './CrossAccountUsage'
import ModelUsage from './ModelUsage'
import './usage.css'

type AgentUsage = {
  worker: string
  active: boolean
  turns: number
  elapsedMs: number
  startedAt?: number
  tokens?: number
  breakdown?: TokenBreakdown
  partial?: boolean
}
type Root = { root: string; task?: string; message?: string; turns: number; peer: number; total: number }
type Wait = Pick<Root, 'root' | 'task' | 'message'> & {
  worker: string
  kind: 'capacity' | 'turns' | 'peer' | 'mission' | 'ceiling'
  retryIssue?: string
  workspace?: boolean
  mission?: string
  workRoot?: string
  turnLimit?: number
  reason: string
}
export type UsageSnapshot = {
  limits: Limits
  limitRevision?: number
  ceilings?: Record<string, number>
  missions?: { id: string; goal: string; total: number; turnLimit: number }[]
  workers: AgentUsage[]
  roots: Root[]
  waits: Wait[]
  since?: number
}
export type ProgressRow = {
  root: Root
  ceiling?: number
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
function tokenCount(tokens: number | undefined, turns: number, demo?: boolean) {
  if (demo) return '—'
  if (tokens != null) return number(tokens)
  return turns ? 'Unknown' : '—'
}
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

function Agents({ p, open, usage, labels }: TableProps & { labels?: Map<string, string> }) {
  const [now, setNow] = useState(Date.now)
  type Column = 'turns' | 'tokens'
  const [sort, setSort] = useState<{ by: Column; ascending: boolean }>({ by: 'turns', ascending: false })
  const workers = useMemo(() => new Map(p.workers.map((w) => [w.id, w])), [p.workers])
  const ranked = useMemo(
    () =>
      [...usage.workers].sort((a, b) => {
        const x = a[sort.by],
          y = b[sort.by]
        // Unknown counts always follow reported counts, including a reported zero.
        if (x == null || y == null) return Number(x == null) - Number(y == null)
        return sort.ascending ? x - y : y - x
      }),
    [usage.workers, sort],
  )
  function heading(by: Column, label: string) {
    const selected = sort.by === by
    const Icon = !selected ? ArrowUpDown : sort.ascending ? ArrowUp : ArrowDown
    return (
      <th aria-sort={selected ? (sort.ascending ? 'ascending' : 'descending') : undefined}>
        <button type="button" onClick={() => setSort({ by, ascending: selected && !sort.ascending })}>
          {label}
          <Icon aria-hidden size={12} />
        </button>
      </th>
    )
  }
  const running = usage.workers.some((w) => w.startedAt != null)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  if (!usage.workers.length) return <p>Add an agent and start a task to track usage here.</p>
  return (
    <>
      <table className="usage-agents" aria-label="Usage by agent">
        <thead>
          <tr>
            <th>Agent</th>
            {heading('turns', 'Turns')}
            <th>Elapsed</th>
            {p.demo ? <th>Tokens</th> : heading('tokens', 'Tokens')}
          </tr>
        </thead>
        <tbody>
          {ranked.map(({ worker, active, turns, elapsedMs, startedAt, tokens, partial }) => {
            const w = workers.get(worker)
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
                      {labels && (
                        <small className="usage-account-label" title={labels.get(worker)}>
                          {labels.get(worker)}
                        </small>
                      )}
                      {active && <small className="usage-live">Active</small>}
                      {w?.archived && <small>Archived</small>}
                    </span>
                  </button>
                </th>
                <td>{number(turns)}</td>
                <td>{!p.demo && (turns || elapsed) ? duration(elapsed) : '—'}</td>
                <td>
                  {tokenCount(tokens, turns, p.demo)}
                  {!p.demo && partial && tokens != null && <small>Partial</small>}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {!p.demo && (
        <p>
          Elapsed time covers observed turns in Relay. Tokens reflect Codex reports by agent. Partial counts
          may be low. Unknown means no reliable count.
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
              <td>{count(row.root.total, row.ceiling ?? 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>Lifetime starts include earlier budgets. Renewals never reset assignment ceilings.</p>
    </>
  )
}

const views = ['Agents', 'Turn sources', 'Task budgets'] as const

export default function Usage({ p, act, open, close, snapshot, panel }: DetailProps) {
  const [view, setView] = useState<(typeof views)[number]>('Agents')
  const budgets = view === 'Task budgets'
  const { missions, usage: ledger } = p as MissionProject & { usage?: UsageSnapshot }
  const runs = useMemo(() => projectRuns(missions), [missions])
  const accounts = useMemo(
    () => (!p.demo && ledger ? accountUsage(p.workers, ledger.workers, snapshot?.accounts) : undefined),
    [p.demo, p.workers, ledger, snapshot?.accounts],
  )
  const usage = ledger && {
    ...ledger,
    workers: accounts?.meters ?? ledger.workers,
    missions: ledger.missions?.map((m) => ({ ...m, goal: runs.byId.get(m.id)?.name ?? m.goal })),
  }
  const rows = usage ? budgetProgress(p, usage) : []
  const target = panel.id?.startsWith('budget:') ? panel.id.slice('budget:'.length) : undefined
  const viewButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (view === 'Agents') return
    viewButton.current?.focus({ preventScroll: true })
    viewButton.current?.scrollIntoView({ block: 'start' })
  }, [view])
  const workers = usage?.workers ?? []
  const active = workers.filter((w) => w.active).length
  const turns = workers.reduce((sum, w) => sum + w.turns, 0)
  const tokens =
    !p.demo && workers.some((w) => w.tokens != null)
      ? workers.reduce((sum, w) => sum + (w.tokens ?? 0), 0)
      : undefined
  const partial = workers.some((w) => w.partial || (w.turns > 0 && w.tokens == null))
  const mix = tokenMix(workers, tokens)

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
                <dt>
                  {turns && view !== 'Turn sources' ? (
                    <button type="button" title="Show turn sources" onClick={() => setView('Turn sources')}>
                      Turns started <ChevronRight size={13} aria-hidden />
                    </button>
                  ) : (
                    'Turns started'
                  )}
                </dt>
                <dd>{number(turns)}</dd>
              </div>
              <div>
                <dt>Tokens{tokens != null && partial && ' · Partial'}</dt>
                <dd>{tokenCount(tokens, turns, p.demo)}</dd>
              </div>
            </dl>
            <TokenCategories mix={mix} />
            {!p.demo && (
              <TokenPrices key={'prices:' + p.id} project={p.id} mix={mix} partial={partial || active > 0} />
            )}
            {p.demo ? (
              <p>
                Demo tasks use simulated slots. Only new starts count toward budgets. No Codex calls or
                tokens.
              </p>
            ) : (
              <p>Turns include unconfirmed start requests. Steering adds no turns.</p>
            )}
            {!p.demo && !!snapshot?.workspaceCapacity?.limit && (
              <p>
                <strong>Workspace turns</strong> · {snapshot.workspaceCapacity.occupied} /{' '}
                {snapshot.workspaceCapacity.limit} slots in use across all projects. Edit this limit in
                Overview.
              </p>
            )}
            <MissionBudgets missions={usage.missions} open={open} />
            <Waits
              key={'waits:' + p.id}
              p={p}
              open={open}
              usage={usage}
              act={act}
              rows={rows}
              target={target}
            />
            {!budgets && (
              <BudgetProgress
                rows={rows.filter((row) => row.highlight)}
                limits={usage.limits}
                open={open}
                showAll={() => setView('Task budgets')}
              />
            )}
            {!p.demo && (
              <AccountUsage key={'accounts:' + p.id} p={p} data={accounts} snapshot={snapshot} act={act} />
            )}
            {!p.demo && <CrossAccountUsage key={'attempts:' + p.id} p={p} snapshot={snapshot} open={open} />}
            <ModelUsage key={p.id} p={p} open={open} />
            <div className="usage-switch">
              <div className="seg" role="group" aria-label="Show usage by">
                {views.map((label) => (
                  <button
                    key={label}
                    type="button"
                    ref={view === label ? viewButton : undefined}
                    className={view === label ? 'chosen' : ''}
                    aria-pressed={view === label}
                    onClick={() => setView(label)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {usage.since != null && <small>Since {new Date(usage.since).toLocaleDateString()}</small>}
            </div>
            {budgets ? (
              <Budgets rows={rows} open={open} usage={usage} />
            ) : view === 'Turn sources' ? (
              <TurnSources runs={runs} roots={usage.roots} turns={turns} open={open} />
            ) : (
              <Agents p={p} open={open} usage={usage} labels={accounts?.labels} />
            )}
          </section>
          <LimitForm key={p.id} p={p} usage={usage} rows={rows} act={act} />
        </div>
      ) : (
        <p className="usage-monitor">Usage data is unavailable for this project.</p>
      )}
    </div>
  )
}
