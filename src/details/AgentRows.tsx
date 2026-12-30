import { noCheckout, webSearch } from '../../server/agent-modules.mjs'
import { ChevronRight, FileDiff, GitBranch, Pencil } from 'lucide-react'
import { Avatar } from '../Avatar'
import { TurnSettings } from '../TurnSettings'
import { agentLabel, agentLabels } from '../agentLabel'
import { unique } from '../records'
import { receiptThread } from './receiptThread'
import type { Message, Project, Worker } from '../types'
import { threadAccount } from './AccountSelect'
import { usePanel } from './context'
import './checkout-account.css'

export function OpenWorker({ id, source, message }: { id: string; source?: string; message?: Message }) {
  const { p, open } = usePanel()
  const w = unique(p.workers, id)
  if (!w) return null
  const name = agentLabel(p.workers, w)
  return (
    <button
      type="button"
      className="rd-identity"
      onClick={() => open(message ? receiptThread(p, id, message) : { kind: 'thread', id, source })}
      title={'Open ' + name}
    >
      <Avatar skin={w.skin} size={21} />
      <span className="rd-ellipsis">{name}</span>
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
  const labels = agentLabels(p.workers.filter((w) => !w.archived))
  return workers.map((w) => {
    const identify = showIds || labels.has(w.id)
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
  const { p, open } = scope
  const account = threadAccount(scope, worker)
  const { textOnly, next } = account
  const policy = withModel && !p.activityStale ? policyEffort(p, worker) : undefined
  const detached = noCheckout(worker)
  const branch = worker.branch || p.branch || 'No branch'
  const cwd = worker.cwd || p.cwd
  const id = worker.run ? worker.run.settings?.model : next?.model
  // A missing account or catalog must never borrow another account's model label.
  const model = account.problem ? undefined : unique(account.profile?.models ?? [], id)
  return (
    <div className="rd-checkout">
      {account.visible && (
        <div className="rd-inline rd-checkout-account">
          <span className="rd-ellipsis" title={account.name}>
            {account.label}
            {account.name && (
              <>
                {' '}
                · <bdi>{account.name}</bdi>
              </>
            )}
          </span>
          {account.problem ? (
            <span className="rd-warn" role="status">
              {account.problem}
            </span>
          ) : (
            textOnly && <span>Signed in</span>
          )}
        </div>
      )}
      <details className="rd-fill">
        <summary title={detached ? 'No checkout' : textOnly ? 'Text only · No checkout or tools' : cwd}>
          {!textOnly && !detached && <GitBranch size={13} />}
          <span className="rd-ellipsis">{detached ? 'No checkout' : textOnly ? 'Text only' : branch}</span>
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
          {detached ? (
            <span>
              No local files or shell.{' '}
              {webSearch(worker) ? 'Hosted web search enabled.' : 'Web search is off.'}
            </span>
          ) : textOnly ? (
            <span>
              Claude receives text. No checkout, tools, delegation or steering. A fresh agent can propose
              edits to files you review. A restart or disconnect requires a new agent.
            </span>
          ) : (
            <>
              <span>
                {p.demo ? 'Example checkout' : worker.cwd ? 'Isolated worktree' : 'Shared checkout'} ·{' '}
                {branch}
              </span>
              {cwd && <code>{cwd}</code>}
            </>
          )}
          {withModel && !p.demo && <TurnSettings worker={worker} next={next} />}
          {!textOnly && !p.demo && worker.codex && !worker.managedDelegation && <DelegationNotice />}
          {withModel && !textOnly && !account.mismatch && !worker.archived && (
            <button className="rd-link" onClick={() => open({ kind: 'worker', id: worker.id })}>
              <Pencil size={12} />
              Edit agent
            </button>
          )}
        </div>
      </details>
      {!detached && !textOnly && (
        <button type="button" className="rd-link" onClick={() => open({ kind: 'git', worker: worker.id })}>
          <FileDiff size={14} />
          Git changes
        </button>
      )}
      {policy && next?.effort && (
        <span className="rd-checkout-policy">
          Next turn · <strong>{next.effort} reasoning</strong> · Role effort policy
        </span>
      )}
    </div>
  )
}
