import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowUpRight, Columns2 } from 'lucide-react'
import type { DetailProps } from '../types'
import { compareMissions, type RunSnapshot, type StageSnapshot } from './compareMissions'
import type { missionChoices } from './missionChoices'
import type { RunRef } from './runSelection'
import './ProgressCompare.css'

type Open = DetailProps['open']
type Choices = ReturnType<typeof missionChoices>
type Props = Pick<DetailProps, 'p' | 'open'> & {
  run: string
  choices: Choices
  tools: ReactNode
  children: ReactNode
}
type Side = 'This run' | 'Other run'

function Summary({
  side,
  name,
  data,
  versus,
  open,
}: {
  side: Side
  name: string
  data?: RunSnapshot
  versus?: RunSnapshot
  open: Open
}) {
  const causes = new Set(versus?.items.map((b) => b.cause))
  const only = versus && data && [...new Set(data.items.map((b) => b.cause))].filter((c) => !causes.has(c))
  return (
    <div className="mc-summary">
      <h4>
        {side} · {name}
      </h4>
      {!data ? (
        <p>Missing or ambiguous stage links.</p>
      ) : (
        <>
          <p>
            {data.complete} of {data.rows.length} complete
            {!!data.cancelled && ' · ' + data.cancelled + ' cancelled'}
          </p>
          {data.turns && (
            <p>
              {data.turns} confirmed stage {data.turns === 1 ? 'turn' : 'turns'}
            </p>
          )}
          {data.items.length ? (
            <details>
              <summary>
                {data.items.length} {data.items.length === 1 ? 'blocker' : 'blockers'} · {data.breakdown}
                {data.items.length === 1 && !!only?.length && (
                  <span className="ms-warning"> · Only here</span>
                )}
              </summary>
              {data.items.map((item) => (
                <button key={item.key} className="ms-link" onClick={() => open(item.panel)}>
                  {item.label} · {item.title}
                </button>
              ))}
            </details>
          ) : (
            <p className="ms-muted">No open blockers</p>
          )}
          {data.items.length > 1 && !!only?.length && (
            <p className="ms-warning">Only here · {only.join(', ')}</p>
          )}
        </>
      )}
    </div>
  )
}

function Stage({
  row,
  side,
  open,
  separate = false,
}: {
  row: StageSnapshot
  side: Side
  open: Open
  separate?: boolean
}) {
  const blockers = [...new Set(row.causes)].filter((cause) => cause !== row.status)
  const details = useId()
  const label = side.toLowerCase() + ' stage ' + row.number + ' ' + row.title
  return (
    <div className="mc-stage">
      <button
        className="ms-link"
        aria-label={'Open ' + label}
        aria-describedby={details}
        onClick={() => open({ kind: 'task', id: row.id })}
      >
        <strong>
          {separate ? row.number + '. ' + row.title : side + ' · Stage ' + row.number}
          <ArrowUpRight size={13} aria-hidden="true" />
        </strong>
        <span id={details}>
          {row.status} · {row.owner}
        </span>
      </button>
      {blockers.length > 0 && <span className="ms-warning">Blocker · {blockers.join(', ')}</span>}
      {row.check && (
        <button
          className="ms-link"
          data-failed={row.check.failed}
          aria-label={row.check.label + ' · ' + label}
          onClick={() => open({ kind: 'task', id: row.id, tab: 'checks', source: row.check?.id })}
        >
          {row.check.label}
        </button>
      )}
    </div>
  )
}

const priority = (s: StageSnapshot) => (s.direct || s.check?.failed ? 0 : s.causes.length ? 1 : 2)

function Separate({ side, data, open }: { side: Side; data?: RunSnapshot; open: Open }) {
  if (!data) return null
  const rows = [...data.rows].sort((a, b) => priority(a) - priority(b))
  const stage = (row: StageSnapshot) => <Stage row={row} side={side} open={open} separate key={row.id} />
  return (
    <div className="mc-separate">
      <h4>{side}</h4>
      {rows.slice(0, 3).map(stage)}
      {rows.length > 3 && (
        <details>
          <summary>
            More stages from {side.toLowerCase()} ({rows.length - 3})
          </summary>
          {rows.slice(3).map(stage)}
        </details>
      )}
    </div>
  )
}

type Comparison = NonNullable<ReturnType<typeof compareMissions>>
function Results({
  data,
  focus,
  reference,
  open,
}: {
  data: Comparison
  focus: string
  reference: string
  open: Open
}) {
  const { current, other, pairs } = data
  const changed = pairs
    ?.filter((pair) => pair.changes.length)
    .sort((a, b) => priority(a.current) - priority(b.current))
  const unchanged = pairs?.filter((pair) => !pair.changes.length)
  const render = ({ current, other, changes }: NonNullable<typeof pairs>[number]) => (
    <div className="mc-pair" key={current.id}>
      <div className="mc-title">
        <strong>{current.title}</strong>
        {changes.length > 0 && <span>{changes.join(' · ')}</span>}
      </div>
      <div className="mc-columns">
        <Stage row={current} side="This run" open={open} />
        <Stage row={other} side="Other run" open={open} />
      </div>
    </div>
  )
  return (
    <>
      <div className="mc-columns mc-overview">
        <Summary side="This run" name={focus} data={current} versus={other} open={open} />
        <Summary side="Other run" name={reference} data={other} versus={current} open={open} />
      </div>
      {(current?.turns || other?.turns) && (
        <p className="mc-note ms-muted">
          Confirmed stage turns exclude delegated tasks, messages and unconfirmed starts.
        </p>
      )}
      {changed && unchanged ? (
        <>
          <p className="mc-note ms-muted" role="status">
            <strong>
              {changed.length} of {pairs?.length} stages with differences.{' '}
            </strong>
            Matched by current goal, stage definitions and prerequisites.
          </p>
          {changed.map(render)}
          {!!unchanged.length && (
            <details className="mc-same">
              <summary>Other stages ({unchanged.length})</summary>
              {unchanged.map(render)}
            </details>
          )}
        </>
      ) : (
        <>
          <p className="mc-note ms-muted" role="status">
            Shown separately. The goals, stages or prerequisites differ or cannot be matched uniquely.
          </p>
          <Separate side="This run" data={current} open={open} />
          <Separate side="Other run" data={other} open={open} />
        </>
      )}
    </>
  )
}

export default function ProgressCompare({ p, run, choices, tools, children, open }: Props) {
  const [active, setActive] = useState(false)
  const [selection, select] = useState<(RunRef & { at: number }) | 'missing'>()
  const ref = selection === 'missing' ? undefined : selection
  const button = useRef<HTMLButtonElement>(null)
  const picker = useRef<HTMLSelectElement>(null)
  const panel = useRef<HTMLElement>(null)
  const id = useId()
  const focus = active && choices.find((c) => c.mission.id === run)
  const alternatives = active ? choices.filter((c) => c.mission.id !== run) : []
  const other = ref && alternatives.find((c) => c.mission.id === ref.mission && c.mission.at === ref.at)
  // Do not silently rebind a deleted or ambiguous selection if its ID reappears.
  useLayoutEffect(() => {
    if (ref && !other) select('missing')
  }, [ref, other])
  const target = other && ref
  const data = useMemo(
    () => (target ? compareMissions(p, { project: p.id, mission: run }, target) : undefined),
    [p, run, target],
  )
  const here = useRef(false)
  useLayoutEffect(() => {
    if (active) picker.current?.focus()
  }, [active])
  useLayoutEffect(() => {
    if (active && here.current && document.activeElement === document.body) picker.current?.focus()
  })
  function close() {
    const fallback = panel.current
      ?.closest('.missions')
      ?.querySelector<HTMLSelectElement>('.ms-picker select')
    setActive(false)
    select(undefined)
    queueMicrotask(() => (button.current ?? fallback)?.focus())
  }
  if (!active)
    return (
      <>
        <div className="ms-toolbar ms-row ms-wrap">
          {tools}
          {choices.length > 1 && (
            <button className="btn" ref={button} onClick={() => setActive(true)}>
              <Columns2 size={14} aria-hidden="true" /> Compare runs
            </button>
          )}
        </div>
        {children}
      </>
    )
  return (
    <section
      ref={panel}
      className="ms-comparison"
      aria-labelledby={id}
      onFocus={() => {
        here.current = true
      }}
      onBlur={() => {
        here.current = false
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        }
      }}
    >
      <div className="mc-controls">
        <div className="ms-row">
          <h3 id={id} className="ms-fill">
            Compare runs
          </h3>
          <button className="ms-link" onClick={close}>
            <ArrowLeft size={14} aria-hidden="true" /> Back to progress
          </button>
        </div>
        <label className="ms-field">
          Compare with
          <select
            ref={picker}
            value={other?.mission.id ?? ''}
            onChange={(e) => {
              const m = alternatives.find((c) => c.mission.id === e.target.value)?.mission
              select(m ? { project: p.id, mission: m.id, at: m.at } : undefined)
              if (panel.current) panel.current.scrollTop = 0
            }}
          >
            <option value="">{alternatives.length ? 'Choose another run' : 'No other runs available'}</option>
            {alternatives.map(({ mission, name, timestamp }) => (
              <option value={mission.id} key={mission.id}>
                {name} · {timestamp}
              </option>
            ))}
          </select>
        </label>
      </div>
      {data && other && focus ? (
        <Results key={other.mission.id} data={data} focus={focus.name} reference={other.name} open={open} />
      ) : (
        <p className="mc-note ms-muted" role="status">
          {selection && 'Comparison run unavailable. '}
          {alternatives.length
            ? 'Choose a run from this project to compare live blockers, owners and outcomes.'
            : 'No other runs available.'}
        </p>
      )}
    </section>
  )
}
