import { developerQuestion } from '../peerLabels'
import { agentLabels } from '../agentLabel'
import { openPeerIssue, peerExchange } from '../../server/peer-exchange.mjs'
import type { Issue, Message, Project } from '../types'

// Only the original question records who asked. Replies still route to the agent.
export function questionAuthor(message: Message, asker: string) {
  return developerQuestion(message) ? 'You for ' + asker : asker
}

// The saved escalation reason contains names from when the turn ended.
// Resolve both ends from the question, never from names or current work.
export function peerQuestion(p: Project, issue: Issue) {
  if (!openPeerIssue(issue)) return
  const exchange = peerExchange(p, issue.message)
  if (!exchange || exchange.issue !== issue) return null
  const { asker, specialist, question: message, task } = exchange
  const labels = agentLabels(p.workers)
  const from = labels.get(asker.id) ?? asker.name
  const to = labels.get(specialist.id) ?? specialist.name
  return { issue, asker, specialist, message, task, from, to, author: questionAuthor(message, from) }
}

// Undefined is an ordinary receipt. Null is a known escalation that can
// no longer be addressed safely, even if an answer editor is already open.
export function receiptQuestion(p: Project, message: Message) {
  if (message.kind !== 'question' || message.state !== 'received') return
  const issue = p.issues.find((i) => i.message === message.id && openPeerIssue(i))
  return issue && peerQuestion(p, issue)
}
