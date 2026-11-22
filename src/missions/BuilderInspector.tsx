import { ArrowDown, Check, FileCode2, Unlink, X } from 'lucide-react'
import type { Project } from '../types'
import { agentLabel } from '../agentLabel'
import { Avatar } from '../Avatar'
import type { Plan, Step } from './plan'

export type Edge = { from: string; to: string }
export function handoff(steps: Step[], edge?: Edge) {
  const from = steps.find((s) => s.id === edge?.from)
  const to = steps.find((s) => s.id === edge?.to)
  if (from && to && to.deps.includes(from.id)) return { from, to }
}

export function BuilderInspector({
  p,
  plan,
  edge,
  change,
  back,
}: {
  p: Project
  plan: Plan
  edge: { from: Step; to: Step }
  change: (mode: 'code' | 'result' | 'remove') => void
  back: () => void
}) {
  const { from, to } = edge
  const code = to.codeDeps.includes(from.id)
  const owner = (step: Step) => p.workers.find((w) => !w.archived && w.id === step.worker)
  const separate = owner(from) && owner(to) && (owner(from)?.cwd || p.cwd) !== (owner(to)?.cwd || p.cwd)
  function endpoint(s: Step) {
    const w = owner(s)
    return (
      <div className="wb-party">
        <span className="wb-no">{plan.steps.indexOf(s) + 1}</span>
        <div>
          <strong>{s.title || 'Untitled stage'}</strong>
          <div className="ms-row ms-muted">
            {w && <Avatar skin={w.skin} size={18} />} {w ? agentLabel(p.workers, w) : 'Choose an owner'}
          </div>
        </div>
      </div>
    )
  }
  return (
    <aside className="ms-side ms-editor wb-inspector" aria-label="Handoff details">
      <div className="ms-row">
        <h3 className="ms-fill">Handoff</h3>
        <button className="icon-btn" aria-label="Back to stage" title="Back to stage" onClick={back}>
          <X size={16} />
        </button>
      </div>
      <div className="wb-chain">
        {endpoint(from)}
        <ArrowDown size={16} />
        {endpoint(to)}
      </div>
      <div>
        <h4>When this runs</h4>
        <p>
          The receiving stage waits for{' '}
          {to.deps.length === 1 ? 'this result' : 'all ' + to.deps.length + ' results'}
          {from.review ? ' and your review of stage ' + (plan.steps.indexOf(from) + 1) : ''}.
        </p>
      </div>
      <div>
        <h4>What the owner receives</h4>
        <p className="ms-row">
          <Check size={15} /> Mission goal and stage instructions
        </p>
        <p className="ms-row">
          <Check size={15} /> Available result excerpt
        </p>
        {from.expected && (
          <div className="wb-note">
            <small>Requested from sender</small>
            <p>{from.expected}</p>
          </div>
        )}
        <p className="ms-muted">
          The report is available after completion. Private chat stays with the sender.
        </p>
      </div>
      {!p.demo && (
        <div>
          <label className="ms-row ms-check">
            <input type="checkbox" checked={code} onChange={() => change(code ? 'result' : 'code')} />
            Require code in recipient checkout
          </label>
          <p className="ms-muted">
            {code
              ? 'Wait for a verified commit in the receiving checkout. Relay won’t merge changes.'
              : separate
                ? 'Different checkouts. Sending a result won’t copy the changed files.'
                : 'This link waits for a result without verifying a commit.'}
          </p>
        </div>
      )}
      <details>
        <summary>
          <FileCode2 size={15} /> Receiving instructions
        </summary>
        {[
          ['Mission', plan.goal],
          ['Stage', to.title],
          ['File scope', to.files],
          ['Success criteria', to.expected],
          ['Context', to.context],
        ].map(([label, value]) =>
          value ? (
            <div className="wb-note" key={label}>
              <small>{label}</small>
              <p>{value}</p>
            </div>
          ) : null,
        )}
      </details>
      <button className="btn ms-danger" onClick={() => change('remove')}>
        <Unlink size={14} /> Disconnect stages
      </button>
    </aside>
  )
}
