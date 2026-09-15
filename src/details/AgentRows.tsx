import { ChevronRight, FileDiff, GitBranch, Pencil } from 'lucide-react'
import { Avatar } from '../Avatar'
import { confirmedNext, turnAccounts, TurnSettings } from '../TurnSettings'
import { by as byId } from '../model'
import type { Project, Worker } from '../types'
import { workerAccount } from './AccountSelect'
import { usePanel } from './context'
import './checkout-account.css'

export function OpenWorker({ id, source }: { id: string; source?: string }) {
  const { p, open } = usePanel()
  const w = byId(p, id)
  if (!w) return null
  return (
    <button
      type="button"
      className="rd-identity"
      onClick={() => open({ kind: 'thread', id, source })}
      title={'Open ' + w.name}
    >
      <Avatar skin={w.skin} size={21} />
      <span className="rd-ellipsis">{w.name}</span>
      <ChevronRight size={13} />
    </button>
  )
}

export function ThreadList({
  workers,
  showBranch = true,
  showIds = false,
}: {
  workers: Worker[]
  showBranch?: boolean
  showIds?: boolean
}) {
  // Keep matching names distinct even when the sender or checkout filters
  // one of the two agents out of the recipient list.
  const { p } = usePanel()
  const counts = new Map<string, number>()
  if (!showIds) {
    for (const worker of p.workers) {
      if (worker.archived) continue
      const key = worker.name.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return workers.map((w) => {
    const identify = showIds || (counts.get(w.name.toLowerCase()) ?? 0) > 1
    const label = [w.name, w.role, identify && w.id, w.queuePaused && 'Queue paused', showBranch && w.branch]
      .filter(Boolean)
      .join(' · ')
    return (
      <option value={w.id} key={w.id} title={identify ? label : undefined}>
        {label}
      </option>
    )
  })
}

export function DelegationNotice() {
  return (
    <span className="rd-muted">
      Older Codex threads may retain native tools that start agents outside Relay’s limits. Create a new agent
      for delegation managed by Relay.
    </span>
  )
}

// The coordinator projects the account-specific plan. Never infer a level
// from the project default or reuse the settings of an active turn.
export function policyEffort(p: Project, worker: Worker) {
  if (p.demo || worker.archived || !p.effortPolicy || p.effortPolicy === 'off') return
  return { hold: worker.effortHold }
}

export function EffortHold({ reason }: { reason: string }) {
  const { p, open } = usePanel()
  return (
    <div className="rd-callout rd-effort-hold" role="status">
      <strong>{p.activityStale ? 'Last known hold' : 'Next turn on hold'}</strong> · {reason}{' '}
      <button type="button" className="rd-link" onClick={() => open({ kind: 'settings', tab: 'project' })}>
        Project settings <ChevronRight size={13} aria-hidden />
      </button>
    </div>
  )
}

export function Checkout({ worker, withModel = false }: { worker: Worker; withModel?: boolean }) {
  const scope = usePanel()
  const { p, snapshot, open } = scope
  const account = workerAccount(scope, worker.accountId ?? 'default')
  const policy = withModel && !p.activityStale ? policyEffort(p, worker) : undefined
  const next = withModel ? confirmedNext(p, worker, turnAccounts(snapshot)) : undefined
  const branch = worker.branch || p.branch || 'No branch'
  const cwd = worker.cwd || p.cwd
  const id = worker.run ? worker.run.settings?.model : next?.model
  // A missing account or catalog must never borrow another account's model label.
  const models = account ? account.selected?.models : snapshot?.models
  const model = models?.find((m) => m.id === id)
  return (
    <div className="rd-checkout">
      {account && (
        <div className="rd-inline rd-checkout-account">
          <span className="rd-ellipsis" title={account.selected?.name}>
            Codex · <bdi>{account.selected?.name ?? 'Account unavailable'}</bdi>
          </span>
          {account.selected && account.problem && <span className="rd-warn">{account.problem}</span>}
        </div>
      )}
      <details className="rd-fill">
        <summary title={cwd}>
          <GitBranch size={13} />
          <span className="rd-ellipsis">{branch}</span>
          {withModel && (
            <span className="rd-ellipsis rd-muted">
              ·{' '}
              {p.demo
                ? 'Demo'
                : model?.name ||
                  id ||
                  (worker.run && !worker.run.turn && !worker.run.settings ? 'Starting' : 'Model unknown')}
            </span>
          )}
          <ChevronRight size={13} />
        </summary>
        <div className="rd-stack rd-tight">
          <span>
            {p.demo ? 'Example checkout' : worker.cwd ? 'Isolated worktree' : 'Shared checkout'} · {branch}
          </span>
          {cwd && <code>{cwd}</code>}
          {withModel && !p.demo && <TurnSettings worker={worker} next={next} />}
          {!p.demo && worker.codex && !worker.managedDelegation && <DelegationNotice />}
          {withModel && !worker.archived && (
            <button className="rd-link" onClick={() => open({ kind: 'worker', id: worker.id })}>
              <Pencil size={12} />
              Edit agent
            </button>
          )}
        </div>
      </details>
      <button type="button" className="rd-link" onClick={() => open({ kind: 'git', worker: worker.id })}>
        <FileDiff size={14} />
        Git changes
      </button>
      {policy && next?.effort && (
        <span className="rd-checkout-policy">
          Next turn · <strong>{next.effort} reasoning</strong> · Role effort policy
        </span>
      )}
    </div>
  )
}
