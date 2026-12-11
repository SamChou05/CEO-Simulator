import { ChevronRight, CircleAlert } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { gateAction } from '../attention/workGate.mjs'
import { missionChoices } from '../missions/missionChoices'
import type { MissionProject } from '../missions/plan'
import { taskMissions, type MissionScope } from '../missions/scope'
import { unique, uniqueById } from '../records'
import type { Panel, Task } from '../types'
import type { Pair } from './connections'

type Review = {
  key: string
  label: string
  owner: string
  task: string
  mission: string
  panel: Panel
}

// Acting on a message is independent of approving a result. Match the
// actual dependency between these two agents, never the latest arrow,
// their names, a draft or an unrelated issue owned by the same reviewer.
export function pairReviews(p: MissionProject, pair: Pair, scope?: MissionScope): Review[] {
  const edge = pair.links[0]
  if (!edge || p.activityStale || p.storageHold || !identifier(p.id)) return []
  const a = unique(p.workers, edge.a)
  const b = unique(p.workers, edge.b)
  if (!a || !b || a === b || a.archived || b.archived || !identifier(a.id) || !identifier(b.id)) return []
  const pending = p.issues.filter((i) => i.kind === 'review' && !i.closed)
  if (!pending.length) return []
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const runs = taskMissions(p)
  const names = new Map(missionChoices(p.missions).map(({ mission, name }) => [mission, name]))
  const reviews: Review[] = []
  for (const issue of pending) {
    const owner = issue.worker === a.id ? a : issue.worker === b.id ? b : undefined
    if (!owner || issue.proposalId || !identifier(issue.id) || unique(p.issues, issue.id) !== issue) continue
    const task = issue.task && tasks.get(issue.task)
    if (
      !task ||
      task.worker !== owner.id ||
      task.status !== 'blocked' ||
      task.planOnly ||
      task.proposal ||
      (task.result != null && issue.result != null && task.result !== issue.result) ||
      pending.some((other) => other !== issue && other.task === task.id)
    )
      continue
    const run = runs.get(task.id)
    if (!run || !identifier(run.id) || (scope && scope.mission !== run)) continue
    const stage = (t: Task & { step?: string }) => {
      const [step, duplicate] = run.steps.filter((s) => s?.task === t.id)
      return (
        identifier(t.id) &&
        step &&
        !duplicate &&
        runs.get(t.id) === run &&
        (!scope || scope.tasks.has(t.id)) &&
        (t.mission == null || t.mission === run.id) &&
        (t.step == null || t.step === step.id)
      )
    }
    const source = owner === a ? b : a
    if (
      !stage(task) ||
      !Array.isArray(task.deps) ||
      !task.deps.some((id) => {
        const dep = tasks.get(id)
        return dep?.worker === source.id && dep.status === 'completed' && stage(dep)
      })
    )
      continue
    const { label, panel } = gateAction(p, { issue, task: task.id, direct: true })
    reviews.push({
      key: JSON.stringify([run.id, run.at, task.id, task.at, owner.id, issue.id, issue.at]),
      label,
      owner: owner.name,
      task: task.title,
      mission: names.get(run) ?? run.goal,
      panel,
    })
  }
  return reviews
}

export function PairReview({ review, open }: { review: Review; open: (target: Panel) => void }) {
  const detail = [review.owner, review.task, review.mission].join(' · ')
  return (
    <button
      type="button"
      className="mi-pair-review"
      aria-label={review.label}
      aria-description={'Needs your review · ' + detail}
      title={review.label + ' · ' + detail}
      onClick={() => open(review.panel)}
    >
      <CircleAlert size={15} aria-hidden />
      <strong>{review.label}</strong>
      <span>
        <bdi>{review.owner}</bdi> · <bdi>{review.mission}</bdi>
      </span>
      <ChevronRight size={14} aria-hidden />
    </button>
  )
}
