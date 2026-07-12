import type { MissionProposal, Panel, Task } from '../types'
import { validWorkflow, type MissionProject, type Plan } from './plan'

type Reference = NonNullable<Panel['proposal']>
type DecisionBlock = 'missing' | 'revised'
export type Reviewed = { kind: 'review'; task: Task; original: MissionProposal }
export type ProposalState =
  | Reviewed
  | { kind: 'launched'; mission: string }
  | { kind: 'unavailable'; reason: string; task?: Task; decisionBlock?: DecisionBlock }

export function proposalKey(project: string, ref: Reference) {
  return 'relay:missions:proposal:' + JSON.stringify([project, ref.task, ref.id])
}

// These stage IDs belong to the reviewed graph. Only the run identity is
// new. Source, owner of the planning turn and review state stay on the task.
export function copyProposal({ goal, steps }: MissionProposal): Plan {
  return { missionId: crypto.randomUUID(), goal, steps: structuredClone(steps) }
}

// This is a snapshot for display. Launch rechecks the proposal and review on
// the server, including when another tab resolves it during the request.
export function resolveProposal(p: MissionProject, ref: Reference): ProposalState {
  const tasks = p.tasks.filter((t) => t.id === ref.task)
  const task = tasks.length === 1 ? tasks[0] : undefined
  const original = task?.proposal
  const unavailable = (reason: string, decisionBlock?: DecisionBlock): ProposalState => ({
    kind: 'unavailable',
    task,
    reason,
    decisionBlock,
  })
  const launch = p.missions?.find((m) => m.proposal?.task === ref.task && m.proposal.id === ref.id)
  if (launch) return { kind: 'launched', mission: launch.id }
  if (!task) return unavailable('The planning task is missing or cannot be identified in this project.')
  if (!task.planOnly || !original || original.id !== ref.id)
    return unavailable('This proposal was removed or replaced. Open the planning task for the current plan.')
  if (original.mission) return { kind: 'launched', mission: original.mission }
  if (original.declinedAt) return unavailable('This proposal was declined. No stages will start.')
  if (task.status === 'cancelled') return unavailable('The planning task was cancelled.')
  const reviews = p.issues.filter((i) => !i.closed && i.kind === 'review' && i.task === task.id)
  const review = reviews[0]
  if (
    task.status !== 'blocked' ||
    reviews.length !== 1 ||
    review.proposalId !== ref.id ||
    review.worker !== task.worker ||
    original.worker !== task.worker
  )
    return unavailable('This proposal is no longer awaiting the same review. Check the planning task.')
  const latest = task.attempts?.at(-1)
  if (latest && (latest.id !== original.attempt || latest.worker !== task.worker))
    return unavailable('The planning attempt changed. Open the latest proposal from the task.')
  const leads = p.workers.filter((w) => w.id === original.worker)
  if (leads.length !== 1 || leads[0].archived)
    return unavailable('The planning agent is unavailable. Check the original task before proceeding.')
  if (leads[0].run) return unavailable('The planning agent still has an active turn. Wait for it to finish.')
  if (!validWorkflow(original)) return unavailable('The proposed stages are incomplete. Request a new plan.')
  // Only decision conflicts expose the review's confirm or decline actions.
  // A missing decision takes precedence if other pins also changed.
  let revised = !!review.reviewChanges?.length
  for (const pin of task.decisionRefs ?? []) {
    const notes = p.notes.filter((n) => n.id === pin.id)
    const version = notes[0]?.revision === undefined ? 1 : notes[0].revision
    if (
      notes.length !== 1 ||
      !notes[0].decision ||
      notes[0].withdrawn ||
      !Number.isSafeInteger(version) ||
      version < 1
    )
      return unavailable(
        'A required decision is missing or withdrawn. Request a new plan from the task.',
        'missing',
      )
    if (version !== pin.revision) revised = true
  }
  if (revised)
    return unavailable(
      'A required decision changed. Review the latest decision on the planning task.',
      'revised',
    )
  return { kind: 'review', task, original }
}
