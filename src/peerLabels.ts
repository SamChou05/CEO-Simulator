import { identifier } from '../server/attempt-evidence.mjs'
import { humanMessage } from '../server/message-source.mjs'
import { agentLabels } from './agentLabel'
import { uniqueById } from './records'
import { messagePairs } from '../server/message-pairs.mjs'
import type { Message, Project, Worker } from './types'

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

// An answer's author is independent of who asked the original question.
// Use this only for a verified exchange or validate the endpoints below.
function developerOrigin(m: Message) {
  return (
    m.createdByUser === true &&
    m.from !== m.to &&
    [m.id, m.from, m.to].every(identifier) &&
    ['message', 'question', 'handoff'].includes(m.kind) &&
    !m.missionQuestion &&
    !m.updateId &&
    !m.noteSource &&
    !('peerSent' in m && m.peerSent)
  )
}

export function developerQuestion(m: Message) {
  return m.kind === 'question' && !m.defer && !m.replyTo && !m.resume && developerOrigin(m)
}

export function developerSenders(p: Project, lookup?: ReturnType<typeof messagePairs>) {
  let workers: Map<string, Worker> | undefined
  return (m: Message) => {
    if (!m.from || !developerOrigin(m) || (m.kind === 'question' && !developerQuestion(m))) return false
    workers ??= new Map(uniqueById(p.workers).map((w) => [w.id, w]))
    const name = workers.get(m.from)?.name
    if (typeof name !== 'string' || !name.trim() || !workers.has(m.to)) return false
    const pair = (lookup ??= messagePairs(p))(m)
    if (!pair) return false
    if (m.replyTo === undefined && m.resume === undefined) return true
    return (
      pair.reply === m && (pair.question?.actedByUser === undefined || pair.question.actedByUser === true)
    )
  }
}

export function messageLabels(p: Project) {
  const peers = peerLabels(p.workers)
  const byUser = developerSenders(p)
  return { ...peers, byUser, sender: (m: Message) => (byUser(m) ? 'You for ' : '') + peers.sender(m) }
}
