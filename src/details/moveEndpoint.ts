import { unique } from '../records'
import type { Project, Snapshot, Worker } from '../types'

export function agentName(p: Project, worker: Worker) {
  const duplicate = p.workers.some(
    (w) => w.id !== worker.id && w.name.toLowerCase() === worker.name.toLowerCase(),
  )
  return duplicate ? worker.name + ' (' + worker.id + ')' : worker.name
}

export function moveEndpoint(p: Project, snapshot: Snapshot | undefined, worker: Worker) {
  const id = worker.accountId ?? 'default'
  const accounts = snapshot?.accounts ?? []
  const selected = unique(accounts, id)
  // A missing profile must never inherit another connection's name or status.
  const single = id === 'default' && !accounts.length
  const connection = single ? snapshot : selected
  const name = single ? 'Default' : selected?.name
  const ambiguous = name && accounts.some((a) => a.id !== id && a.name === name)
  const status = !name
    ? 'Account unavailable'
    : p.activityStale || !connection
      ? 'Status unknown'
      : !connection.online
        ? 'Offline'
        : connection.signedIn === false
          ? 'Signed out'
          : !connection.signedIn
            ? 'Checking sign-in'
            : undefined
  return {
    agent: agentName(p, worker),
    account: name ? name + (ambiguous ? ' (' + id + ')' : '') : id,
    status,
    branch: (worker.cwd ? worker.branch : p.branch) || 'Branch unknown',
    cwd: worker.cwd || p.cwd,
  }
}
