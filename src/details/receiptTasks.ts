import { attemptAccount } from '../../server/accounts/routing.mjs'
import type { MessageLinks } from '../messageExchange'
import { unique } from '../records'
import type { Message, Project, Task } from '../types'

// messageLinks already requires unique task IDs. Corroborate the recorded
// sender against that exact assignment, even if ownership has since moved.
function sourceTask(p: Project, source: Message, task?: Task, answer?: Message) {
  if (!task || !unique(p.workers, task.worker) || task.at > source.at || (answer && source.at > answer.at))
    return
  const sender = unique(p.workers, source.from)
  if (!sender) return
  const attempts = task.attempts ?? []
  const owns = (id: unknown) => {
    const run = typeof id === 'string' && unique(attempts, id)
    return run && attemptAccount(run, sender) && (!run.recovery || run.recovery.task === task.id)
  }
  // The question's delivery attempt belongs to the specialist. Only the
  // senderAttempt and an assignment-bound return can confirm the asker.
  if ('senderAttempt' in source && source.senderAttempt !== undefined && !owns(source.senderAttempt)) return
  if (answer?.resume && answer.attempt != null && answer.state !== 'sent' && !owns(answer.attempt)) return
  if (task.worker === sender.id || attempts.some((a) => attemptAccount(a, sender))) return task
}

export function receiptTasks(p: Project, m: Message, links: MessageLinks) {
  if (m.replyTo === undefined && m.resume === undefined) return { origin: sourceTask(p, m, links.origin) }
  // Never turn a broken return link into a generic link to the specialist's job.
  if (links.reply !== m || !links.question) return {}
  return {
    origin: links.origin !== links.request ? sourceTask(p, m, links.origin) : undefined,
    request: sourceTask(p, links.question, links.request, m),
  }
}
