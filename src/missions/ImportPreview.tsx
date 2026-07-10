import { useLayoutEffect, useRef } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { Worker } from '../types'
import type { parseWorkflow } from './workflowJson.mjs'
import type { Step } from './plan'

type Props = ReturnType<typeof parseWorkflow> & {
  workers: Worker[]
  assign: (index: number, worker: string) => void
}

function ownerHint(name: string, workers: Worker[]) {
  if (!name.trim()) return 'No owner suggested'
  const matches = workers.filter((w) => w.name === name).length
  const note = matches === 0 ? ' · No active match' : matches > 1 ? ' · Multiple matches' : ''
  return 'Suggested owner “' + name + '”' + note
}

function Fields({ step }: { step: Step }) {
  const fields = [
    ['File scope', step.files],
    ['Success criteria', step.expected],
    ['Context', step.context],
  ].filter(([, value]) => value)
  if (!fields.length) return null
  return (
    <details className="ms-json-fields">
      <summary>{fields.map(([name]) => name).join(' · ')}</summary>
      {fields.map(([name, value]) => (
        <div key={name}>
          <strong>{name}</strong>
          <p>{value}</p>
        </div>
      ))}
    </details>
  )
}

export default function ImportPreview({ workflow, owners, workers, assign }: Props) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    heading.current?.focus()
    heading.current?.scrollIntoView({ block: 'start' })
  }, [])
  return (
    <aside className="ms-side ms-json-preview" aria-label="Import preview">
      <h3 tabIndex={0} ref={heading}>
        Import preview
      </h3>
      <p className="ms-json-goal">{workflow.goal}</p>
      <p className="ms-muted">
        {workers.length
          ? 'Names are suggestions. Pick each owner here or assign them in the plan.'
          : 'No active agents. Apply the draft, then add an agent in the stage editor.'}
      </p>
      <ol>
        {workflow.steps.map((step, i) => (
          <li key={step.id}>
            <div className="ms-row ms-muted">
              <span className="ms-fill">
                Stage {i + 1} · {step.id}
              </span>
              {step.review && (
                <span className="ms-row">
                  <ShieldCheck size={14} /> Review required
                </span>
              )}
            </div>
            <strong>{step.title}</strong>
            <p className="ms-muted">
              {step.deps.length ? 'After ' + step.deps.join(', ') : 'No prerequisites'}
              {!!step.codeDeps.length && ' · Code required from ' + step.codeDeps.join(', ')}
            </p>
            <Fields step={step} />
            <label className="ms-field">
              <span className="ms-muted">{ownerHint(owners[i], workers)}</span>
              <select
                aria-label={'Owner for stage ' + (i + 1)}
                value={step.worker}
                disabled={!workers.length}
                onChange={(event) => assign(i, event.target.value)}
              >
                <option value="">Choose later</option>
                {workers.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} · {w.role}
                    {w.branch && ' · ' + w.branch}
                    {workers.some((other) => other.id !== w.id && other.name === w.name) &&
                      ' · ' + w.id.slice(-6)}
                  </option>
                ))}
              </select>
            </label>
          </li>
        ))}
      </ol>
    </aside>
  )
}
