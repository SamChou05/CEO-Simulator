import { useId, useLayoutEffect, useRef, useState } from 'react'
import { CirclePause, GitFork, List, ShieldCheck, UserRound, Waypoints } from 'lucide-react'
import { Avatar } from '../Avatar'
import { statuses } from '../model'
import { agentLabel } from '../agentLabel'
import type { Status, Worker } from '../types'
import { layers, type Vertex } from './plan'

export type Stage = Vertex & {
  title: string
  owner?: Worker
  codeDeps?: string[]
  review?: boolean
  status?: Status
  unavailable?: boolean
  hint?: string
  queuePaused?: boolean
}
export type View = 'graph' | 'list'

export function ViewPicker({
  view,
  change,
  builder,
  changeBuilder,
}: {
  view: View
  change: (v: View) => void
  builder?: boolean
  changeBuilder?: (show: boolean) => void
}) {
  const switchView = (v: View) => {
    changeBuilder?.(false)
    change(v)
  }
  return (
    <div role="group" aria-label="Workflow view" className="ms-switch">
      {changeBuilder && (
        <button
          aria-pressed={!!builder}
          title="Arrange stages and draw handoffs"
          onClick={() => changeBuilder(true)}
        >
          <Waypoints size={15} /> Builder
        </button>
      )}
      <button aria-pressed={!builder && view === 'graph'} onClick={() => switchView('graph')}>
        <GitFork size={14} /> Graph
      </button>
      <button aria-pressed={!builder && view === 'list'} onClick={() => switchView('list')}>
        <List size={14} /> List
      </button>
    </div>
  )
}

type Props = {
  workers: Worker[]
  stages: Stage[]
  view: View
  selected?: string
  choose: (id: string) => void
}
const height = 98,
  gapX = 20,
  gapY = 42
type Point = { x: number; y: number }
function connections(a: Point, b: Point, width: number) {
  const x = a.x + width / 2,
    y = a.y + height
  const u = b.x + width / 2,
    v = b.y - 2
  if (b.y - y === gapY)
    return 'M' + x + ' ' + y + ' C' + [x, y + gapY * 0.7, u, v - gapY * 0.7, u, v].join(' ')
  // Use the outer gutter to skip rows without drawing through other cards.
  return `M${x} ${y} v10 q0 10 -10 10 H21 q-10 0 -10 10 V${v - 30} q0 10 10 10 H${u - 10} q10 0 10 10 v10`
}

export function Flow({ workers, stages, view, choose, selected }: Props) {
  const marker = useId()
  const target = useRef<HTMLButtonElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [available, resize] = useState(0)
  const rows = layers(stages)
  const graph = view === 'graph' && !!rows
  useLayoutEffect(() => {
    const el = viewport.current
    if (!el) return
    const fit = () => resize(el.clientWidth)
    const observer = new ResizeObserver(fit)
    observer.observe(el)
    fit()
    return () => observer.disconnect()
  }, [graph])
  const columns = Math.max(1, ...(rows || []).map((r) => r.length))
  const width = Math.max(146, Math.min(192, Math.floor((available - 36 + gapX) / columns) - gapX))
  const canvas = columns * (width + gapX) - gapX + 36
  const points = new Map<string, Point>()
  rows?.forEach((row, i) => {
    const start = (canvas - (row.length * (width + gapX) - gapX)) / 2
    row.forEach((s, j) => points.set(s.id, { x: start + j * (width + gapX), y: 24 + i * (height + gapY) }))
  })
  const active = selected && graph ? points.get(selected) : undefined
  useLayoutEffect(() => {
    target.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, graph, active?.x, active?.y])

  function card(stage: Stage) {
    const index = stages.indexOf(stage) + 1
    const numbers = (ids: string[]) =>
      ids
        .map((dep) => stages.findIndex((s) => s.id === dep) + 1)
        .sort((a, b) => a - b)
        .join(', ')
    const after = numbers(stage.deps)
    const code = numbers(stage.codeDeps || [])
    const owner = stage.owner
    const label = agentLabel(workers, owner)
    const queuePaused = stage.status ? stage.queuePaused : owner?.queuePaused
    const position = points.get(stage.id)
    return (
      <button
        className="ms-node"
        key={stage.id}
        style={graph && position ? { left: position.x, top: position.y, width, height } : undefined}
        ref={selected === stage.id ? target : undefined}
        aria-pressed={selected ? selected === stage.id : undefined}
        title={stage.title || 'Stage ' + index}
        disabled={stage.unavailable}
        onClick={() => choose(stage.id)}
      >
        <span className="ms-row ms-node-top">
          <span>
            <span className={graph && width < 185 ? 'ms-sr' : undefined}>Stage </span>
            {index}
          </span>
          {stage.review && (
            <span className="ms-review" role="img" aria-label="Review required" title="Review required">
              <ShieldCheck size={13} />
            </span>
          )}
          {stage.status && (
            <span className="ms-status" data-state={stage.status}>
              {statuses[stage.status]}
            </span>
          )}
        </span>
        <strong className={!stage.title.trim() ? 'ms-muted' : ''}>
          {stage.title.trim() || 'Untitled stage'}
        </strong>
        <span className="ms-row ms-owner">
          {owner ? <Avatar size={19} skin={owner.skin} /> : <UserRound size={14} />}
          <span className="ms-truncate" title={label}>
            {label || (stage.status || stage.unavailable ? 'Owner unavailable' : 'Choose owner')}
          </span>
          {graph && queuePaused && (
            <span className="ms-warning" title="Agent queue paused" aria-hidden="true">
              <CirclePause size={14} />
            </span>
          )}
        </span>
        <span className={graph ? 'ms-sr' : 'ms-after'}>
          {after
            ? 'After stage' + (stage.deps.length > 1 ? 's ' : ' ') + after
            : stage.status || stage.unavailable || queuePaused
              ? ''
              : 'No earlier stages'}
          {code && ' · Code required from ' + code}
          {queuePaused && <span className="ms-warning">{after && ' · '}Agent queue paused</span>}
        </span>
        {stage.hint && <span className={graph ? 'ms-sr' : 'ms-hint'}>{stage.hint}</span>}
      </button>
    )
  }
  if (!graph || !rows)
    return (
      <ol className="ms-list" aria-label="Workflow stages">
        {stages.map((s) => (
          <li key={s.id}>{card(s)}</li>
        ))}
      </ol>
    )

  return (
    <div className="ms-graph" ref={viewport} role="group" aria-label="Stage dependencies">
      <div className="ms-canvas" style={{ width: canvas, height: rows.length * (height + gapY) - gapY + 48 }}>
        <svg aria-hidden="true" width="100%" height="100%">
          <defs>
            <marker id={marker} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
              <path d="M0 0 6 3 0 6Z" fill="context-stroke" />
            </marker>
          </defs>
          {stages.map((s) =>
            s.deps.map((id) => (
              <path
                key={id + '.' + s.id}
                d={connections(points.get(id)!, points.get(s.id)!, width)}
                data-active={selected === id || selected === s.id}
                strokeDasharray={s.codeDeps?.includes(id) ? '5 3' : undefined}
                strokeWidth="1.6"
                fill="none"
                markerEnd={'url(#' + marker + ')'}
              />
            )),
          )}
        </svg>
        {rows.flat().map(card)}
      </div>
    </div>
  )
}
