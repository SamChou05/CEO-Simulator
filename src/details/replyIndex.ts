import { planningReplies } from '../proposalSearch'
import type { Project, Worker } from '../types'

// Tasks and fork points must agree on which chat rows identify one completed reply.
export function replyIndex(p: Project, w: Worker, tasks = p.tasks.filter((task) => task.worker === w.id)) {
  const proposals = new Map(
    tasks.flatMap((task) => (task.proposal?.message ? [[task.proposal.message, task] as const] : [])),
  )
  const isPlanning = planningReplies(p)
  const chatIds = new Set<string>()
  const replies = new Map<string, string>()
  const canCite = !w.archived && p.workers.filter((worker) => worker.id === w.id).length === 1
  for (const c of w.chat) {
    // A duplicate item ID cannot identify one particular source.
    if (chatIds.has(c.id)) replies.delete(c.id)
    else if (
      canCite &&
      c.role === 'agent' &&
      c.completedReply === true &&
      !('planningReply' in c && c.planningReply) &&
      c.id &&
      !isPlanning(w, c) &&
      !proposals.has(c.id) &&
      c.text.trim()
    )
      replies.set(c.id, c.text)
    chatIds.add(c.id)
  }
  return { proposals, isPlanning, chatIds, replies }
}
