import { completionEndpoints, ruleAccount } from '../server/completion-address.mjs'
import { agentLabels } from './agentLabel'
import { uniqueById } from './records'
import { turnAccounts } from './TurnSettings'
import type { Project, Snapshot, Worker } from './types'
import { accountLabels, turnAccount } from './work/threadAccount'

export function address(sender: Worker, recipient: Worker) {
  return { from: sender.id, to: recipient.id, endpoints: completionEndpoints(sender, recipient) }
}

export function updateRecipients(p: Project, snapshot?: Snapshot) {
  const profiles = turnAccounts(snapshot)
  return new Map(
    uniqueById(p.workers)
      .filter((worker) => {
        const account = turnAccount(worker, profiles)
        return !worker.archived && !!ruleAccount(worker) && !account.mismatch && !account.ambiguous
      })
      .map((worker) => [worker.id, worker]),
  )
}

export type RuleParty = { name: string; role: string; account: string; skin: number }

// A group review shows the same qualified names on every route. Keep
// display labels out of the ID, role and account fields checked on save.
export function ruleParticipants(p: Project, snapshot?: Snapshot) {
  const names = agentLabels(p.workers)
  const profiles = accountLabels(p, turnAccounts(snapshot))
  const parties = new Map<string, RuleParty>()
  for (const w of updateRecipients(p, snapshot).values()) {
    const profile = profiles.get(w)
    if (w.accountId && w.accountId !== 'default' && !profile.profile) continue
    parties.set(w.id, {
      name: names.get(w.id) ?? w.name,
      role: w.role,
      account: p.demo ? 'Demo' : (profile.name ?? 'Default'),
      skin: w.skin,
    })
  }
  return parties
}
