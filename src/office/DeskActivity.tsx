import { useLayoutEffect, useRef, useState } from 'react'
import { Activity, ArrowRight, FilePenLine, MessageSquare, SquareTerminal, X } from 'lucide-react'
import type { Panel, Project, Worker } from '../types'
import { DeskCode } from './DeskCode'
import { recentEvents } from './observations'
import { turnActivity } from './TurnActivity'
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
  const turn = worker && turnActivity(project, worker)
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
        {worker && turn ? (
          <>
            <div className="desk-activity-phase" role="status">
              <strong>{turn.phase}</strong>
              {turn.summary && <span className="desk-live-summary"> · {turn.summary}</span>}
              {mission && <small>{mission}</small>}
            </div>
            <div
              key={worker.id}
              className="desk-activity-scroll"
              role="region"
              aria-label="Activity details"
              tabIndex={0}
            >
              {turn.groups.length > 0 && (
                <>
                  <h3 className="desk-live-heading">
                    Open now · {turn.total} <small>Oldest start</small>
                  </h3>
                  <ul aria-label="Open operations">
                    {turn.groups.map(({ kind, Icon, label, since }) => (
                      <li key={kind}>
                        <Icon size={15} aria-hidden="true" />
                        <span>{label}</span>
                        <time dateTime={new Date(since).toISOString()}>{stamp.format(since)}</time>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <DeskCode
                project={project}
                worker={worker}
                changes={() => {
                  dismiss()
                  open({ kind: 'git', worker: worker.id })
                }}
              />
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
            </div>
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
