import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, ChevronRight, ChevronsUpDown, Pencil, X } from 'lucide-react'
import type { Task, Worker } from '../types'
import { usePanel } from './context'
import { moveRequest } from './moveRequest'
import './queue.css'

type Edit =
  | { kind: 'cancel'; id: string; version?: string }
  | { kind: 'move'; id: string; expectedQueue: ReturnType<typeof moveRequest>['expectedQueue'] }

function PositionPicker({
  queue,
  index,
  close,
  move,
}: {
  queue: Task[]
  index: number
  close: () => void
  move: (position: number) => void
}) {
  const { busy } = usePanel()
  const [position, setPosition] = useState(index + 1)
  // Describe the destination relative to the order *after* removing this row.
  const remaining = queue.filter((_, i) => i !== index)
  return (
    <div
      className="rd-inline rd-position-picker"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
          e.preventDefault()
          close()
        }
      }}
    >
      <select
        autoFocus
        className="rd-fill"
        aria-label="New queue position"
        value={position}
        disabled={busy}
        onChange={(e) => setPosition(Number(e.target.value))}
      >
        {queue.map((_, i) => (
          <option key={i} value={i + 1}>
            {i + 1} · {i === 0 ? 'First' : 'After ' + remaining[i - 1].title}
          </option>
        ))}
      </select>
      <button
        className="rd-primary rd-mini"
        disabled={busy || position === index + 1}
        onClick={() => move(position)}
      >
        Move
      </button>
      <button
        className="rd-icon"
        title="Close position chooser"
        aria-label="Close position chooser"
        disabled={busy}
        onClick={close}
      >
        <X size={15} />
      </button>
    </div>
  )
}

export function Queue({ queue, worker }: { queue: Task[]; worker: Worker }) {
  const { open, run, busy, foreground } = usePanel()
  const [edit, setEdit] = useState<Edit>()
  const [notice, setNotice] = useState('')
  const [restore, setRestore] = useState<string>()
  const anchor = useRef<HTMLButtonElement>(null)
  const activeTask = worker.run?.task
  const checking = queue.some((task) => task.id === activeTask)
  const locked = busy || checking || worker.archived
  const stale =
    edit?.kind === 'move' &&
    (checking ||
      worker.archived ||
      edit.expectedQueue.length !== queue.length ||
      queue.some(
        (task, i) =>
          task.id !== edit.expectedQueue[i][0] ||
          (task.assignmentVersion ?? null) !== edit.expectedQueue[i][1],
      ))
  const outdated =
    edit?.kind === 'cancel' &&
    !queue.some((task) => task.id === edit.id && task.assignmentVersion === edit.version)
  useLayoutEffect(() => {
    if (!edit || (!stale && !outdated)) return
    setEdit(undefined)
    if (stale) {
      setNotice('Queue changed. Review the new order.')
      setRestore(edit.id)
    }
  }, [edit, stale, outdated])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 4000)
    return () => clearTimeout(timer)
  }, [notice])

  // Restore the same task, not the row that occupies its old position.
  useLayoutEffect(() => {
    if (!restore || busy) return
    const button = anchor.current
    if (
      foreground !== false &&
      button &&
      (document.activeElement === document.body || document.activeElement === button)
    ) {
      button.focus({ preventScroll: true })
      button.closest('.rd-queued-row')?.scrollIntoView({ block: 'nearest' })
    }
    setRestore(undefined)
  }, [busy, restore, foreground])

  async function move(task: Task, from: number, position: number) {
    if (locked || stale || position === from || position < 1 || position > queue.length) return
    setEdit(undefined)
    setNotice('')
    if (await run('moveQueued', moveRequest(task, queue, position)))
      setNotice('Moved from ' + from + ' to ' + position + '.')
    setRestore(task.id)
  }

  function choose(task: Task, position: number) {
    setNotice('')
    const { expectedQueue } = moveRequest(task, queue, position)
    setEdit({ kind: 'move', id: task.id, expectedQueue })
  }

  return (
    <div className="rd-stack">
      <div className="rd-inline">
        <h3 className="rd-title">Queue</h3>
        <span className="rd-muted" role="status">
          {checking
            ? 'Checking prerequisites before start'
            : worker.archived
              ? 'Restore this agent to reorder.'
              : notice}
        </span>
      </div>
      {queue.map((task, index) => {
        const position = index + 1
        const selected = edit?.id === task.id ? edit : undefined
        const choosing = selected?.kind === 'move' && !stale
        const close = () => {
          setEdit(undefined)
          setRestore(task.id)
        }
        const protectedTask = busy || task.id === activeTask
        return (
          <div key={task.id} className="rd-queued-row">
            <div className="rd-inline rd-tight">
              {queue.length > 1 ? (
                <button
                  className="rd-queue-position"
                  disabled={locked}
                  ref={restore === task.id ? anchor : undefined}
                  aria-label={'Queue position ' + position + ' of ' + queue.length + ' for ' + task.title}
                  aria-keyshortcuts="ArrowUp ArrowDown"
                  aria-expanded={choosing}
                  title="Change position · ↑ or ↓ to move one place"
                  onKeyDown={(e) => {
                    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
                    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
                    e.preventDefault()
                    if (!e.repeat) void move(task, position, position + (e.key === 'ArrowUp' ? -1 : 1))
                  }}
                  onClick={() => (choosing ? close() : choose(task, position))}
                >
                  {position}
                  <ChevronsUpDown size={14} />
                </button>
              ) : (
                <span className="rd-muted">{position}</span>
              )}
              <button
                className="rd-fill rd-queue-title"
                title="View task"
                onClick={() => open({ kind: 'task', id: task.id })}
              >
                <span className="rd-fill">{task.title}</span>
                <ChevronRight size={14} />
              </button>
            </div>
            {choosing ? (
              <PositionPicker
                queue={queue}
                index={index}
                close={close}
                move={(to) => move(task, position, to)}
              />
            ) : selected?.kind === 'cancel' && !outdated ? (
              <div className="rd-inline rd-wrap rd-cancel-actions">
                <span className="rd-fill rd-muted">Remove this task?</span>
                <div className="rd-inline">
                  <button className="rd-btn rd-mini" disabled={busy} onClick={() => setEdit(undefined)}>
                    Keep
                  </button>
                  <button
                    className="rd-danger rd-mini"
                    disabled={protectedTask}
                    onClick={() =>
                      run('cancel', {
                        id: task.id,
                        queuedOnly: true,
                        worker: task.worker,
                        expectedAssignmentVersion: selected.version,
                      })
                    }
                  >
                    Confirm cancellation
                  </button>
                </div>
              </div>
            ) : (
              <div className="rd-inline rd-wrap">
                <button
                  className="rd-link"
                  disabled={protectedTask}
                  onClick={() => open({ kind: 'task', id: task.id, tab: 'edit' })}
                >
                  <Pencil size={13} /> Edit
                </button>
                {index > 0 && (
                  <button
                    className="rd-link"
                    title={'Move to front · ' + task.title}
                    disabled={locked}
                    onClick={() => move(task, position, 1)}
                  >
                    <ArrowUp size={14} /> Move to front
                  </button>
                )}
                <span className="rd-fill" />
                <button
                  className="rd-link rd-warn"
                  disabled={protectedTask}
                  onClick={() => {
                    setNotice('')
                    setEdit({ kind: 'cancel', id: task.id, version: task.assignmentVersion })
                  }}
                >
                  Cancel
                </button>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
