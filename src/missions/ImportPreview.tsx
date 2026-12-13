import { useId, useLayoutEffect, useRef } from 'react'
import { ShieldCheck } from 'lucide-react'
import { agentLabel } from '../agentLabel'
import type { Worker } from '../types'
import type { ImportOwner } from './importOwners.mjs'
import type { parseWorkflow } from './workflowJson.mjs'
import type { Step } from './plan'

type Props = ReturnType<typeof parseWorkflow> & {
  roster: Worker[]
  workers: ImportOwner[]
  choices: Map<string, ImportOwner>
  assign: (stage: string, worker: string) => void
}

function ownerHint(name: string, workers: ImportOwner[]) {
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

function OwnerPicker({
  index,
  stage,
  suggested,
  selected,
  workers,
  labels,
  assign,
}: Pick<Props, 'workers' | 'assign'> & {
  labels: Map<string, string | undefined>
  index: number
  stage: string
  suggested: string
  selected?: ImportOwner
}) {
  const hint = useId()
  const picker = useRef<HTMLSelectElement>(null)
  const warning = selected?.warning
  return (
    <div className={warning ? 'ms-json-owner-error' : undefined} tabIndex={-1}>
      <label className="ms-field">
        <span className="ms-muted">{ownerHint(suggested, workers)}</span>
        <select
          ref={picker}
          title={selected && !warning ? labels.get(selected.id) : undefined}
          aria-label={'Owner for stage ' + (index + 1)}
          aria-invalid={warning ? true : undefined}
          aria-describedby={warning ? hint : undefined}
          value={warning ? '' : selected?.id || ''}
          disabled={!workers.length}
          onChange={(event) => assign(stage, event.target.value)}
        >
          <option value="" disabled={!!warning}>
            {warning ? 'Choose an owner' : 'Choose later'}
          </option>
          {workers.map((w) => (
            <option key={w.id} value={w.id}>
              {labels.get(w.id) || w.name} · {w.role}
              {w.branch && ' · ' + w.branch}
            </option>
          ))}
        </select>
      </label>
      {warning && (
        <>
          <p className="ms-danger" id={hint}>
            {warning}{' '}
            {workers.length
              ? 'Choose again or leave this stage unassigned.'
              : 'Choose later to leave this stage unassigned.'}
          </p>
          <button
            type="button"
            className="ms-link"
            aria-label={'Choose later for stage ' + (index + 1)}
            aria-describedby={hint}
            onClick={(e) => {
              // The button goes away. Keep Escape and Tab inside the editor.
              const target = workers.length ? picker.current : e.currentTarget.parentElement
              target?.focus({ preventScroll: true })
              assign(stage, '')
            }}
          >
            Choose later
          </button>
        </>
      )}
    </div>
  )
}

export default function ImportPreview({ workflow, owners, workers, roster, choices, assign }: Props) {
  const labels = new Map(roster.map((w) => [w.id, agentLabel(roster, w)]))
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
          ? 'Names are suggestions. Your choices apply only to the draft.'
          : 'No active agents. Leave stages unassigned and add agents in the plan.'}
      </p>
      <ol>
        {workflow.steps.map((step, i) => (
          <li key={step.id}>
            <div className="ms-row ms-muted">
              <span className="ms-fill">
                Stage {i + 1} · {step.id}
              </span>
              {step.review ? (
                <span className="ms-row">
                  <ShieldCheck size={14} /> Review required
                </span>
              ) : (
                <span>No review</span>
              )}
            </div>
            <strong>{step.title}</strong>
            <p className="ms-muted">
              {step.deps.length ? 'After ' + step.deps.join(', ') : 'No prerequisites'}
              {!!step.codeDeps.length && ' · Code required from ' + step.codeDeps.join(', ')}
            </p>
            <Fields step={step} />
            <OwnerPicker
              index={i}
              stage={step.id}
              suggested={owners[i]}
              selected={choices.get(step.id)}
              workers={workers}
              labels={labels}
              assign={assign}
            />
          </li>
        ))}
      </ol>
    </aside>
  )
}
