import { useLayoutEffect, useRef, useState } from 'react'
import { Activity, ArrowRight, FilePenLine, MessageSquare, SquareTerminal, X } from 'lucide-react'
import type { Panel, Project, Worker } from '../types'
import { recentEvents, turnPhase } from './observations'
import './desk-activity.css'

const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' })
type Props = {
  project: Project
  workers: Worker[]
  initial: string
  relation: (w: Worker) => string | undefined
  close: () => void
  open: (panel: Panel) => void
}

export function DeskActivity({ project, workers, initial, relation, close, open }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  const [id, setId] = useState(initial)
  const worker = workers.find((w) => w.id === id)
  const events = worker ? recentEvents(project, id) : []
  const mission = worker && relation(worker)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    select.current?.focus()
    return () => el.close()
  }, [])
  function dismiss() {
    dialog.current?.close()
    close()
  }
  return (
    <dialog
      className="desk-activity"
      ref={dialog}
      aria-label="Agent activity"
      onCancel={dismiss}
      onKeyDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) dismiss()
      }}
    >
      <div>
        <div className="desk-activity-heading">
          <Activity size={17} aria-hidden="true" /> Agent activity
          <button aria-label="Close agent activity" onClick={dismiss}>
            <X size={17} />
          </button>
        </div>
        <select
          aria-label="Activity for agent"
          ref={select}
          value={worker?.id ?? ''}
          onChange={(e) => setId(e.target.value)}
        >
          {!worker && (
            <option disabled value="">
              Agent unavailable
            </option>
          )}
          {workers.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} · {w.role}
            </option>
          ))}
        </select>
        {worker ? (
          <>
            <div className="desk-activity-phase" role="status">
              <strong>{turnPhase(project, worker)}</strong>
              {mission && <small>{mission}</small>}
            </div>
            <h3>{project.demo ? 'Simulated' : 'Recent'} thread events</h3>
            {events.length ? (
              <>
                <ol>
                  {events.map(({ kind, label, at }, i) => {
                    const Icon =
                      kind === 'command'
                        ? SquareTerminal
                        : kind === 'file'
                          ? FilePenLine
                          : kind === 'message' || kind === 'reply'
                            ? MessageSquare
                            : Activity
                    return (
                      <li key={i}>
                        <Icon size={15} aria-hidden="true" />
                        {label}
                        <time dateTime={new Date(at).toISOString()}>{stamp.format(at)}</time>
                      </li>
                    )
                  })}
                </ol>
                <p>Events may be from earlier turns.</p>
              </>
            ) : (
              <p>No recent thread events to preview.</p>
            )}
            <button
              className="desk-activity-open"
              onClick={() => {
                dismiss()
                open({ kind: 'thread', id: worker.id, tab: 'activity' })
              }}
            >
              Open thread activity <ArrowRight size={15} />
            </button>
          </>
        ) : (
          <p role="status">This agent is no longer available.</p>
        )}
      </div>
    </dialog>
  )
}
