import { identifier } from '../server/attempt-evidence.mjs'
import { humanMessage } from '../server/message-source.mjs'
import { agentLabels } from './agentLabel'
import { uniqueById } from './records'
import type { Message, Worker } from './types'

// Include archived peers in history. A stored ID must resolve to one agent,
// even when a different record with the same ID has since been archived.
export function peerLabels(workers: Worker[]) {
  const labels = agentLabels(workers)
  const choices = uniqueById(workers)
    .filter((w) => identifier(w.id) && typeof w.name === 'string' && w.name.trim())
    .map((w) => (labels.has(w.id) ? { ...w, name: labels.get(w.id)! } : w))
  const agents = new Map(choices.map((w) => [w.id, w]))
  const worker = (id?: string) => (id ? agents.get(id) : undefined)
  const name = (id?: string) => worker(id)?.name ?? 'Agent unavailable'
  const sender = (m: Message) => (humanMessage(m) ? 'You' : name(m.from))
  return { name, sender, worker, choices }
}
