import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ClipboardList, ListFilter, X } from 'lucide-react'
import { displayId } from '../records'
import { FindDialog } from '../FindDialog'
import type { Frames } from './mapReplayHistory'

type Props = {
  frames: Frames
  selected?: string
  filter: (task?: string) => void
  freeze: () => void
}

function choices(frames: Frames) {
  type Choice = { key: string; id: string; title: string; count: number }
  const tasks = new Map<string, Choice>()
  // Use the latest exchange as the sort key, independent of task creation.
  for (let i = frames.length - 1; i >= 0; i--) {
    const { task, taskKey } = frames[i]
    if (!taskKey || !task) continue
    const option = tasks.get(taskKey)
    if (option) option.count++
    else tasks.set(taskKey, { key: taskKey, id: task.id, title: task.title, count: 1 })
  }
  const items = [...tasks.values()]
  const short = displayId(items.map((row) => row.id))
  return items.map((row) => ({ ...row, short: short(row.id) }))
}

const pageSize = 40

export function ReplayTasks({ frames, selected, filter, freeze }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const firstNew = useRef<HTMLButtonElement>(null)
  const [searching, show] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, more] = useState(pageSize)
  // Show more moves below the new results and vanishes on the last page.
  // Only explicit pagination should move focus, never an incoming message.
  useLayoutEffect(() => {
    if (limit > pageSize) firstNew.current?.focus()
  }, [limit])
  const items = useMemo(() => (searching ? choices(frames) : []), [frames, searching])
  const search = query.trim().toLowerCase()
  const matches = search
    ? items.filter(
        ({ title, id }) => title.toLowerCase().includes(search) || id.toLowerCase().includes(search),
      )
    : items
  if (!searching && !selected && !frames.some((item) => item.taskKey)) return null
  function choose(key: string) {
    dialog.current?.close()
    filter(key)
  }
  return (
    <>
      <button
        type="button"
        className="map-replay-scope"
        aria-label="Filter replay by task"
        aria-pressed={!!selected}
        aria-haspopup="dialog"
        title="Filter replay by task"
        onClick={() => {
          freeze()
          show(true)
          dialog.current?.showModal()
        }}
      >
        <ListFilter size={15} aria-hidden />
        <span>Task</span>
      </button>
      <FindDialog
        dialog={dialog}
        label="Filter replay by task"
        query={query}
        setQuery={(text) => {
          setQuery(text)
          more(pageSize)
        }}
        reset={() => {
          setQuery('')
          more(pageSize)
          show(false)
        }}
        searchLabel="Search tasks with messages"
        closeLabel="Close task search"
        placeholder="Task title or ID"
        chooseOnly={matches.length === 1 ? () => choose(matches[0].key) : undefined}
      >
        {matches.slice(0, limit).map((item, index) => (
          <button
            type="button"
            key={item.key}
            ref={index === limit - pageSize ? firstNew : undefined}
            aria-pressed={selected === item.key}
            title={item.title}
            onClick={() => choose(item.key)}
          >
            <strong dir="auto">{item.title}</strong>
            <span>
              <bdi>{item.short}</bdi>
              {item.count === 1 ? '1 message' : item.count + ' messages'}
            </span>
          </button>
        ))}
        {limit < matches.length && (
          <button type="button" onClick={() => more(limit + pageSize)}>
            Show more tasks
          </button>
        )}
        {matches.length === 0 && <p role="status">No matching tasks in these messages.</p>}
      </FindDialog>
    </>
  )
}

export function TaskSelection({
  task,
  clear,
  open,
}: {
  task: Frames[number]['task']
  clear: () => void
  open: (id: string) => void
}) {
  return (
    <div className="map-replay-selection">
      <button
        type="button"
        disabled={!task}
        onClick={() => task && open(task.id)}
        title={task ? 'Open task · ' + task.title : undefined}
      >
        <ClipboardList size={14} aria-hidden />
        <bdi>{task?.title ?? 'Task unavailable'}</bdi>
      </button>
      <button
        type="button"
        onClick={(event) => {
          // Clear unmounts this control. An unavailable task can also leave
          // the replay without any tasks and remove the filter button.
          const panel = event.currentTarget.closest('.map-replay')
          panel?.querySelector<HTMLButtonElement>(task ? '.map-replay-scope' : '.map-replay-end')?.focus()
          clear()
        }}
        title="Clear task filter"
        aria-label="Clear task filter"
      >
        <X size={14} />
      </button>
    </div>
  )
}
