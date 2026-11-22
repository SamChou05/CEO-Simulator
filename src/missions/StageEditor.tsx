import { useState } from 'react'
import { Link2, Trash2, UserRoundPlus } from 'lucide-react'
import { Avatar } from '../Avatar'
import { agentLabel } from '../agentLabel'
import type { DetailProps } from '../types'
import { descendants, type Step } from './plan'

type Props = Pick<DetailProps, 'p' | 'open'> & {
  steps: Step[]
  step: Step
  change: (data: Partial<Step>) => void
  remove: () => void
  requiredStage?: boolean
  requiredReview?: boolean
}

function toggle(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
}

function Prerequisites({ steps, step, change, p }: Omit<Props, 'remove' | 'open'>) {
  const blocked = descendants(steps, step.id)
  function connect(id: string) {
    const deps = toggle(step.deps, id)
    change({ deps, codeDeps: step.codeDeps.filter((d) => deps.includes(d)) })
  }
  return (
    <fieldset className="ms-prereqs">
      <legend>
        <span className="ms-row">
          <Link2 size={14} /> Start after
        </span>
      </legend>
      <div>
        {steps.map((s, i) => {
          if (s.id === step.id) return null
          const checked = step.deps.includes(s.id)
          const name = 'Stage ' + (i + 1)
          return (
            <div key={s.id}>
              <label className="ms-row ms-check">
                <input
                  type="checkbox"
                  disabled={blocked.has(s.id)}
                  checked={checked}
                  onChange={() => connect(s.id)}
                />
                <span className="ms-fill">
                  {name}
                  {s.title.trim() && ' · ' + s.title}
                </span>
                {blocked.has(s.id) && <small>Would create a cycle</small>}
              </label>
              {checked && !p.demo && (
                <label className="ms-row ms-check ms-code">
                  <input
                    type="checkbox"
                    aria-label={'Require code from ' + name}
                    checked={step.codeDeps.includes(s.id)}
                    onChange={() => change({ codeDeps: toggle(step.codeDeps, s.id) })}
                  />
                  Require code in this owner’s checkout
                </label>
              )}
            </div>
          )
        })}
      </div>
      <p className="ms-muted">
        {!step.deps.length
          ? 'No earlier stages. This stage queues at launch.'
          : step.codeDeps.length
            ? 'Code prerequisites wait for a verified commit in the receiving checkout. Relay won’t merge changes.'
            : 'Wait for all selected results and requested reviews. Files stay in their checkout.'}
      </p>
    </fieldset>
  )
}

export default function StageEditor({
  p,
  open,
  steps,
  step,
  change,
  remove,
  requiredStage,
  requiredReview,
}: Props) {
  const [confirming, setConfirming] = useState<Step[]>()
  const owners = p.workers.filter((w) => !w.archived)
  const owner = owners.find((w) => w.id === step.worker)
  const dependent = steps.some((s) => s.deps.includes(step.id))
  return (
    <aside className="ms-side ms-editor" aria-label="Stage editor">
      <div className="ms-row">
        <h3 className="ms-fill">Stage {steps.indexOf(step) + 1}</h3>
        {steps.length > 1 && !requiredStage && (
          <button
            className="icon-btn"
            aria-label="Remove stage"
            title="Remove stage"
            onClick={() => setConfirming(steps)}
          >
            <Trash2 size={15} />
          </button>
        )}
      </div>
      {confirming === steps && (
        <div className="ms-confirm">
          Remove this stage? {dependent && 'Other stages will stop waiting for it.'}
          <div className="ms-row">
            <button className="btn" onClick={() => setConfirming(undefined)}>
              Keep stage
            </button>
            <button className="btn ms-danger" onClick={remove}>
              Confirm removal
            </button>
          </div>
        </div>
      )}
      <label className="ms-field">
        Stage goal
        <textarea
          required
          name="title"
          rows={2}
          placeholder="What should the owner accomplish?"
          value={step.title}
          onChange={(e) => change({ title: e.target.value })}
        />
      </label>
      <label className="ms-field">
        Owner
        <span className="ms-row">
          {owner && <Avatar skin={owner.skin} size={27} />}
          <select
            name="worker"
            title={agentLabel(p.workers, owner)}
            required
            value={owner?.id || ''}
            onChange={(e) => change({ worker: e.target.value })}
          >
            <option value="" disabled>
              {step.worker && !owner ? 'Owner unavailable · Reassign' : 'Choose an agent'}
            </option>
            {owners.map((w) => (
              <option key={w.id} value={w.id}>
                {agentLabel(p.workers, w)}
                {w.queuePaused && ' · Queue paused'}
                {w.lead && ' · Team lead'} · {w.role}
                {w.branch && ' · ' + w.branch}
              </option>
            ))}
          </select>
        </span>
      </label>
      {!owners.length && (
        <button
          className="btn"
          onClick={() => open({ kind: 'worker', onWorkerCreated: (id: string) => change({ worker: id }) })}
        >
          <UserRoundPlus size={15} /> Add agent
        </button>
      )}
      {steps.length > 1 && <Prerequisites steps={steps} step={step} p={p} change={change} />}
      <label className="ms-field">
        File scope
        <input
          name="files"
          placeholder="Files or folders, separated by commas"
          value={step.files}
          onChange={(e) => change({ files: e.target.value })}
        />
      </label>
      <label className="ms-field">
        Success criteria
        <textarea
          name="expected"
          rows={2}
          placeholder="How should the owner verify the result?"
          value={step.expected}
          onChange={(e) => change({ expected: e.target.value })}
        />
      </label>
      <label className="ms-row ms-check">
        <input
          type="checkbox"
          disabled={requiredReview}
          checked={step.review}
          onChange={() => change({ review: !step.review })}
        />
        Require my review before completion
      </label>
      <label className="ms-field">
        Context
        <textarea
          name="context"
          rows={2}
          placeholder="Constraints, links or handoff details"
          value={step.context}
          onChange={(e) => change({ context: e.target.value })}
        />
      </label>
    </aside>
  )
}
