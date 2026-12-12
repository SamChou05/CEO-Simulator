import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Panel, Project } from '../types'
import type { Plan, Step } from './plan'
import type { capacityPreview } from './capacityPreview.mjs'
import type { scopePreview } from './scopePreview.mjs'
import { firstTurns, forecastInputs } from './firstTurns.mjs'

type Props = {
  p: Project
  projects?: Project[]
  proposal?: Panel['proposal']
  steps: Step[]
  info: ReturnType<typeof capacityPreview>
  scope: ReturnType<typeof scopePreview>
  turnLimit?: Plan['turnLimit']
  select: (stage: number) => void
}

const initialRows = 4

// Trial input belongs to the open preview, never to settings or the draft.
export function StageForecast({
  p,
  projects,
  proposal,
  steps,
  info,
  scope: currentScope,
  turnLimit,
  select,
}: Props) {
  const [input, setInput] = useState('')
  const [all, showAll] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const firstExtra = useRef<HTMLButtonElement>(null)
  const hint = useId()
  const listId = useId()
  useLayoutEffect(() => {
    if (all) firstExtra.current?.focus()
  }, [all])
  const n = Number(input)
  const valid = /^\d+$/.test(input) && Number.isSafeInteger(n)
  const limit = valid ? n : info.limit
  const { queue, scope } = useMemo(
    () => forecastInputs(p, steps, currentScope, projects, proposal),
    [p, steps, currentScope, projects, proposal],
  )
  const current = useMemo(
    () => firstTurns(queue, steps, info, scope, info.limit, turnLimit),
    [queue, steps, info, scope, turnLimit],
  )
  const forecast = useMemo(
    () => (limit === info.limit ? current : firstTurns(queue, steps, info, scope, limit, turnLimit)),
    [current, limit, queue, steps, info, scope, turnLimit],
  )
  const owners = new Map(info.owners.map((owner) => [owner.worker.id, owner]))
  const { rows, possible, free, ahead, restored } = forecast
  const workspace = info.workspace !== undefined
  const uncapped = !n && info.workspace !== null && !info.workspace?.limit
  const availability = uncapped
    ? 'no slot cap'
    : free === undefined
      ? 'free slots unknown'
      : free + (free === 1 ? ' free slot' : ' free slots')
  const status = !input
    ? 'Preview only. Enter 0 for no ' + (workspace ? 'project cap.' : 'cap.')
    : valid
      ? 'Preview only · ' + availability
      : 'Use a whole number of 0 or more.'
  return (
    <section className="ms-forecast" aria-label="First turn estimate">
      <div className="ms-forecast-controls">
        <h3>What if?</h3>
        <label>
          {workspace ? 'Project cap' : 'Concurrency'}
          <input
            ref={field}
            type="text"
            aria-label={workspace ? 'Try a concurrent turn cap (project cap)' : 'Try a concurrent turn cap'}
            inputMode="numeric"
            placeholder={info.limit === 0 ? 'No cap' : String(info.limit ?? '?')}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-invalid={!!input && !valid}
            aria-describedby={hint}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault()
            }}
          />
        </label>
        <button
          type="button"
          className="ms-link"
          disabled={!input}
          onClick={() => {
            setInput('')
            field.current?.focus()
          }}
        >
          Reset
        </button>
      </div>
      <div role="status" className="ms-forecast-output">
        <span id={hint} className={input && !valid ? 'ms-danger' : 'ms-muted'}>
          {status}
        </span>
        <strong>
          {valid && 'Trial · '}
          {possible === undefined ? 'Availability unknown' : possible + ' of ' + rows.length + ' could start'}
          {valid && <span className="ms-muted"> · Current estimate {current.possible ?? 'unknown'}</span>}
        </strong>
      </div>
      <ol id={listId} aria-label="Stage estimates">
        {rows.slice(0, all ? rows.length : initialRows).map(({ stage, reason, state }) => {
          const step = steps[stage - 1]
          const owner = owners.get(step.worker)
          const previous = current.rows[stage - 1].reason
          const changed = previous !== reason
          return (
            <li key={step.id} data-state={state} data-changed={changed}>
              <button
                type="button"
                ref={stage === initialRows + 1 ? firstExtra : undefined}
                className="ms-link"
                title={step.title}
                aria-label={'Edit forecast stage ' + stage + ' ' + step.title}
                onClick={() => select(stage)}
              >
                <span>{stage}</span>
                <span>{step.title || 'Untitled stage'}</span>
              </button>
              <span className="ms-forecast-owner">
                {owner?.worker.name || 'Unassigned'}
                {!!owner?.queued && ' · ' + owner.queued + ' queued'}
              </span>
              <span className="ms-forecast-reason">
                <b>{reason}</b>
                {changed && <span className="ms-muted"> · {previous} at current cap</span>}
                {step.review && ' · Review after result'}
                {state === 'possible' && scope.unknown.includes(stage) && ' · Scope unknown'}
              </span>
            </li>
          )
        })}
      </ol>
      <div className="ms-forecast-notes">
        {rows.length > initialRows && (
          <button
            type="button"
            className="ms-link"
            aria-expanded={all}
            aria-controls={listId}
            onClick={() => showAll(!all)}
          >
            {all ? 'Show first ' + initialRows : 'Show all ' + rows.length + ' stages'}
          </button>
        )}
        <p className="ms-muted">
          Estimate in worker order.{' '}
          {info.workspace?.limit ? 'Projects rotate. No workspace slot is reserved by this estimate. ' : ''}
          {restored > 0 &&
            (restored === 1
              ? 'One connecting agent would reserve a ' + (workspace ? 'project slot. ' : 'slot. ')
              : restored + ' connecting agents would reserve ' + (workspace ? 'project slots. ' : 'slots. '))}
          {ahead > 0 &&
            'Assumes ' + ahead + ' existing ' + (ahead === 1 ? 'queue uses a slot. ' : 'queues use slots. ')}
          {turnLimit === undefined
            ? 'Mission limits may reduce starts. '
            : typeof turnLimit === 'number' && turnLimit > 0 && 'Mission limit ' + turnLimit + '. '}
          Relay rechecks queues and files at launch.
        </p>
      </div>
    </section>
  )
}
