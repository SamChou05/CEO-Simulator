import { noCheckout } from '../../server/agent-modules.mjs'
import { profileConflict } from '../../server/accounts/routing.mjs'
import { loginChange } from '../work/loginChange.mjs'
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
  const endpoint = {
    agent: agentName(p, worker),
    branch: noCheckout(worker) ? 'No checkout' : (worker.cwd ? worker.branch : p.branch) || 'Branch unknown',
    cwd: noCheckout(worker) ? undefined : worker.cwd || p.cwd,
  }
  // The ID can now belong to another provider. Keep the saved reference
  // without borrowing the replacement profile's name or connection state.
  const accounts = snapshot?.accounts ?? []
  const selected = unique(accounts, id)
  if (worker.threadAccountMismatch || profileConflict(worker, selected))
    return { ...endpoint, account: id, status: 'Thread account mismatch' }
  // A missing profile must never inherit another connection's name or status.
  const single = id === 'default' && !accounts.length
  const connection = single ? snapshot : selected
  const name = single ? 'Default' : selected?.name
  const ambiguous = name && accounts.some((a) => a.id !== id && a.name === name)
  const status = !name
    ? 'Account unavailable'
    : p.activityStale || !connection
      ? 'Status unknown'
      : !p.demo && connection.accountChanged
        ? loginChange.label
        : !connection.online
          ? 'Offline'
          : connection.signedIn === false
            ? 'Signed out'
            : !connection.signedIn
              ? 'Checking sign-in'
              : undefined
  return {
    ...endpoint,
    account: name ? name + (ambiguous ? ' (' + id + ')' : '') : id,
    status,
  }
}
