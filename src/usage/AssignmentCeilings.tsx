import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { uniqueById } from '../missions/missionChoices'
import type { DetailProps } from '../types'
import type { UsageSnapshot } from './Usage'
import { RootCeiling } from './RootCeiling'
import './AssignmentCeilings.css'

type Props = Pick<DetailProps, 'p' | 'act'> & {
  usage: UsageSnapshot
  editing?: string
  edit: (root?: string) => void
}

// The editor stays mounted independently of a hold. The hold may disappear
// or turn into a different budget decision before the save response arrives.
export function AssignmentCeilings({ p, usage, editing, edit, act }: Props) {
  const [expanded, expand] = useState(false)
  const [selected, select] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  const previous = useRef(editing)
  useLayoutEffect(() => {
    if (!editing && previous.current) toggle.current?.focus()
    previous.current = editing
  }, [editing])
  const caps = usage.ceilings ?? {}
  const count = Object.keys(caps).length
  if (!editing && !count && !p.tasks.some((t) => !t.parent && t.assignmentVersion)) return null
  const tasks = expanded || editing ? uniqueById(p.tasks).filter((t) => !t.parent) : []
  if (editing) {
    const task = tasks.find((t) => 'task:' + t.id === editing)
    const close = () => edit()
    if (!task)
      return (
        <div>
          <p role="alert">The original assignment is unavailable. No ceiling can be edited here.</p>
          <button type="button" className="btn" onClick={close}>
            Close editor
          </button>
        </div>
      )
    return <RootCeiling key={editing} p={p} usage={usage} task={task} act={act} close={close} />
  }
  const choice = selected && tasks.find((t) => t.id === selected)
  const owners = expanded && new Map(p.workers.map((w) => [w.id, w.name]))
  const totals = expanded && new Map(usage.roots.map((row) => [row.root, row.total]))
  return (
    <section className="assignment-ceilings" aria-label="Assignment ceilings">
      <button type="button" ref={toggle} aria-expanded={expanded} onClick={() => expand(!expanded)}>
        Assignment ceilings <small>{count ? count + ' set' : 'Limit one task'}</small>
        <ChevronDown size={15} aria-hidden />
      </button>
      {owners && totals && (
        <>
          <p>One lifetime ceiling covers a root task, its delegated work and related messages.</p>
          <label>
            Root assignment
            <select value={choice ? choice.id : ''} onChange={(e) => select(e.target.value)}>
              <option value="">Choose an assignment</option>
              {tasks
                .sort((a, b) => Number(!!caps['task:' + b.id]) - Number(!!caps['task:' + a.id]))
                .map((task) => {
                  const key = 'task:' + task.id
                  return (
                    <option key={key} value={task.id}>
                      {task.title} · {owners.get(task.worker) || task.worker} · {task.id}
                      {caps[key]
                        ? ' · ' + (totals.get(key) ?? 0).toLocaleString() + ' / ' + caps[key].toLocaleString()
                        : ''}
                    </option>
                  )
                })}
            </select>
          </label>
          {choice && (
            <button type="button" className="btn" onClick={() => edit('task:' + choice.id)}>
              {caps['task:' + choice.id] ? 'Edit ceiling' : 'Set ceiling'}
            </button>
          )}
        </>
      )}
    </section>
  )
}
