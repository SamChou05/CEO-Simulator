import { useEffect, useState } from 'react'
import { ArrowUpRight, Square } from 'lucide-react'
import type { Project } from '../types'
import type { RunningShell } from './useTerminal'

type Props = {
  project: Project
  running: RunningShell[]
  active: string
  onOpen(worker: string, id: string): void
  onStop(id: string): void
}

export default function ProjectShells({ project, running, active, onOpen, onStop }: Props) {
  const [confirm, setConfirm] = useState('')
  // Restoring an agent invalidates the pending confirmation, even if that
  // agent is later archived again while the overview remains open.
  useEffect(() => {
    if (!confirm) return
    const shell = running.find((s) => s.id === confirm)
    if (!shell || shell.stopping || project.workers.some((w) => !w.archived && w.cwd === shell.cwd))
      setConfirm('')
  }, [confirm, running, project.workers])
  return (
    <section className="term-project" aria-label="Running project shells">
      {!running.length && <p>No shells running in this project.</p>}
      {running.map((shell) => {
        const shared = shell.cwd === project.cwd
        const agents = project.workers.filter((w) => w.cwd === shell.cwd)
        const owner = agents.find((w) => !w.archived)
        const worker = shared ? '' : owner?.id
        const label = shared
          ? 'Shared checkout'
          : owner?.name || (agents.length ? agents[0].name + ' · Archived' : 'Detached checkout')
        const heading = shell.title + ' · ' + label
        const confirming = worker === undefined && confirm === shell.id && !shell.stopping
        return (
          <div className="term-running" key={shell.id} role="group" aria-label={heading}>
            <i className={'dot ' + (shell.stopping ? 'blocked' : 'working')} />
            <div>
              <strong>{heading}</strong>
              <small title={shell.cwd}>
                {new Date(shell.openedAt).toLocaleString()} · {shell.cwd}
              </small>
              {confirming && <span>Stopping this shell may discard unsaved work.</span>}
            </div>
            {shell.stopping ? (
              <small>Stopping…</small>
            ) : active === shell.id ? (
              <small>Current</small>
            ) : worker !== undefined ? (
              <button className="btn" onClick={() => onOpen(worker, shell.id)}>
                Open <ArrowUpRight size={14} />
              </button>
            ) : confirming ? (
              <>
                <button className="btn" onClick={() => setConfirm('')}>
                  Cancel
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    setConfirm('')
                    onStop(shell.id)
                  }}
                >
                  Confirm stop
                </button>
              </>
            ) : (
              <button className="btn" onClick={() => setConfirm(shell.id)}>
                <Square size={13} /> Stop
              </button>
            )}
          </div>
        )
      })}
    </section>
  )
}
