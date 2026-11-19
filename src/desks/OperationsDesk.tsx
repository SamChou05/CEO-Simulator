import {
  Ban,
  CalendarDays,
  Check,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  ListChecks,
  Plus,
  UserRound,
} from 'lucide-react'
import { useState } from 'react'
import { useToday } from './deskDate'
import { stageNames, type DeskItem, type DeskViewProps } from './types'
import './operations.css'

const stages = [
  { id: 'todo', title: stageNames.operations.todo, icon: CircleDashed },
  { id: 'doing', title: stageNames.operations.doing, icon: CircleDot },
  { id: 'blocked', title: stageNames.operations.blocked, icon: Ban },
  { id: 'done', title: stageNames.operations.done, icon: CircleCheck },
] as const

const buckets = [
  { id: 'blocked', title: stageNames.operations.blocked },
  { id: 'late', title: 'Overdue' },
  { id: 'today', title: 'Today' },
  { id: 'upcoming', title: 'Upcoming' },
  { id: 'undated', title: 'No due date' },
  { id: 'done', title: stageNames.operations.done },
]

function bucket(item: DeskItem, today: string) {
  if (item.stage === 'done' || item.stage === 'blocked') return item.stage
  if (!item.date) return 'undated'
  return item.date === today ? 'today' : item.date < today ? 'late' : 'upcoming'
}

function order(a: DeskItem, b: DeskItem) {
  // Keep recent completions at the top. Otherwise show the next deadline first.
  if (a.stage === 'done' && b.stage === 'done') return b.updatedAt - a.updatedAt
  if (a.date === b.date) return b.updatedAt - a.updatedAt
  if (!a.date || !b.date) return a.date ? -1 : 1
  return a.date < b.date ? -1 : 1
}

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const longDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

function due(date: string, today: string) {
  if (!date) return 'No due date'
  if (date === today) return 'Today'
  const format = date.slice(0, 4) === today.slice(0, 4) ? shortDate : longDate
  return format.format(new Date(date + 'T00:00:00Z'))
}

export function OperationsDesk({ items, view, open, create, save }: DeskViewProps) {
  const today = useToday()
  const board = view === 'board'
  const [saving, setSaving] = useState<string[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [announcement, announce] = useState('')
  const [drag, setDrag] = useState<DeskItem>()
  const [target, setTarget] = useState('')
  const groups = new Map<string, DeskItem[]>()
  for (const item of items) {
    const key = board ? item.stage : bucket(item, today)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  }

  async function change(item: DeskItem, stage: DeskItem['stage']) {
    if (item.stage === stage || saving.includes(item.id)) return
    setSaving((ids) => [...ids, item.id])
    setErrors((prev) => ({ ...prev, [item.id]: '' }))
    try {
      await save({ ...item, stage })
      announce(item.title + ' moved to ' + stageNames.operations[stage])
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not update this task.'
      setErrors((prev) => ({ ...prev, [item.id]: message }))
    } finally {
      setSaving((ids) => ids.filter((id) => id !== item.id))
    }
  }

  function endDrag() {
    setDrag(undefined)
    setTarget('')
  }

  function task(item: DeskItem) {
    const stage = stages.find((s) => s.id === item.stage)!
    const done = stage.id === 'done'
    const pending = saving.includes(item.id)
    const toggle = done ? 'Reopen ' + item.title : 'Mark ' + item.title + ' done'
    return (
      <li key={item.id} data-stage={item.stage} aria-busy={pending}>
        <div className="ops-task">
          <button
            type="button"
            className="ops-toggle"
            disabled={pending}
            aria-label={toggle}
            title={done ? 'Reopen task' : 'Mark done'}
            onClick={() => change(item, done ? 'todo' : 'done')}
          >
            {done ? <CircleCheck size={18} /> : <Circle size={18} />}
            {!done && <Check size={11} className="ops-tick" />}
          </button>
          <button
            type="button"
            className="ops-open"
            onClick={() => open(item.id)}
            draggable={board && !pending}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('application/x-relay-operation', 'move')
              setDrag(item)
            }}
            onDragEnd={endDrag}
          >
            <span className="ops-sr">Open task </span>
            <span className="ops-title">{item.title}</span>
            {!board && (
              <span className="ops-stage">
                <stage.icon size={13} />
                {stage.title}
              </span>
            )}
            <span className="ops-owner">
              <UserRound size={13} />
              {item.label || 'Unassigned'}
            </span>
            <span className="ops-date" data-late={!done && !!item.date && item.date < today}>
              <CalendarDays size={13} />
              {item.date ? (
                <time dateTime={item.date} title={item.date}>
                  {due(item.date, today)}
                </time>
              ) : (
                'No due date'
              )}
            </span>
          </button>
        </div>
        {errors[item.id] && <p role="alert">{errors[item.id]}</p>}
      </li>
    )
  }

  if (!items.length && !board)
    return (
      <div className="ops-empty">
        <ListChecks size={28} />
        <h3>No tasks yet</h3>
      </div>
    )

  return (
    <div className="ops-desk" data-view={view}>
      <div className="ops-sr" role="status">
        {announcement}
      </div>
      <div className="ops-groups">
        {(board ? stages : buckets).map((group) => {
          const rows = groups.get(group.id) || []
          if (!rows.length && !board) return null
          const lane = board ? stages.find((s) => s.id === group.id) : undefined
          const movable = drag && lane && drag.stage !== lane.id
          return (
            <section
              key={group.id}
              className="ops-group"
              aria-label={group.title}
              data-stage={group.id}
              data-target={target === group.id}
              onDragOver={(event) => {
                if (!movable) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                setTarget(group.id)
              }}
              onDragLeave={(event) => {
                if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
                  return
                setTarget('')
              }}
              onDrop={(event) => {
                if (!drag || !lane) return
                event.preventDefault()
                // Save the revision that was actually dragged, even if another
                // window has since changed this task.
                if (event.dataTransfer.getData('application/x-relay-operation') === 'move')
                  void change(drag, lane.id)
                endDrag()
              }}
            >
              <div className="ops-heading">
                {lane && <lane.icon size={15} />}
                <h3>{group.title}</h3>
                <span>{rows.length}</span>
                {lane && (
                  <button
                    type="button"
                    aria-label={'Add task to ' + lane.title}
                    title={'Add task to ' + lane.title}
                    onClick={() => create({ stage: lane.id })}
                  >
                    <Plus size={15} />
                  </button>
                )}
              </div>
              {rows.length ? <ul>{rows.sort(order).map(task)}</ul> : <p className="ops-vacant">No tasks</p>}
            </section>
          )
        })}
      </div>
    </div>
  )
}
