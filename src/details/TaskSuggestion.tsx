import { useMemo } from 'react'
import { Check, UserRoundCheck } from 'lucide-react'
import { agentLabel } from '../agentLabel'
import { useWakeAt } from '../attention/useAttention'
import { agentRoster } from '../missions/agentAvailability'
import { accountAdvice } from '../missions/compareAccounts'
import { assignmentScopes } from '../missions/scopePreview.mjs'
import { unique, uniqueById } from '../records'
import type { TaskContent } from '../TaskTemplates'
import { confirmedNext, turnAccounts } from '../TurnSettings'
import type { Project, Snapshot, Worker } from '../types'
import { observedQuota, useQuotaUpdates } from '../usage/quotaObservation'
import { accountLabels } from '../work/threadAccount'
import { WorkerGoalMatch } from '../WorkerGoalMatch'
import { usePanel } from './context'
import { taskMatch, workHistory } from './taskMatch'

type Props = {
  people: Worker[]
  assigned: Worker
  content: TaskContent
  choose: (id: string) => void
}

function candidates(p: Project, snapshot: Snapshot, files: string) {
  if (p.activityStale || p.storageHold || unique(snapshot.projects, p.id) !== p) return
  const order = p.accountRecommendations?.order
  if (order && (!order.length || uniqueById(order).length !== order.length)) return
  const roster = agentRoster(p, snapshot)
  const accounts = turnAccounts(snapshot)
  const labels = accountLabels(p, accounts)
  const draft = {
    id: '',
    worker: '',
    title: '',
    files,
    review: false,
    deps: [],
    codeDeps: [],
    context: '',
    expected: '',
  }
  const conflicts = files.trim() && assignmentScopes(roster.scopes, [draft], new Set([1])).conflicts
  return (worker: Worker, assigned: Worker, now: number) => {
    if (worker.archived || worker.threadAccountMismatch) return
    const wait = roster.reason(worker)
    // Shared limits can delay an otherwise idle queue. Individual holds and
    // earlier work remove the agent from consideration.
    if (
      wait &&
      !['Project paused', 'Needs a workspace slot', 'Needs a free slot', 'Capacity unknown'].includes(wait)
    )
      return
    if (conflicts && conflicts.some((c) => c.checkout === (worker.cwd || p.cwd) && c.worker !== worker.id))
      return
    const status = p.demo && wait === 'Capacity unknown' ? undefined : wait
    if (p.demo) return { status, rank: 0 }
    const { profile, problem, text } = labels.get(worker)
    if (problem || !profile) return
    const account = labels.visible ? text : undefined

    // Without explicit account preferences, stay on the selected profile.
    // With approvals, check each agent's own next turn against its profile.
    if (!order) {
      if (profile.id !== (assigned.accountId ?? 'default')) return
      if (worker.provider === 'claude') {
        if (!confirmedNext(p, worker, accounts)) return
        return { status, rank: 0, account }
      }
      const quota = observedQuota(profile, now)
      if (!quota.skip) return { status, rank: 0, account, until: quota.until }
      return
    }
    const { checks } = accountAdvice(p, worker, snapshot, now)
    if (!checks) return
    const rank = checks.findIndex((c) => c.id === profile.id && c.match)
    if (rank < 0) return
    const from = profile.id !== (assigned.accountId ?? 'default') ? labels.get(assigned).text : undefined
    return { status, rank, account, from, until: checks[rank].until }
  }
}

export function TaskSuggestion({ people, assigned, content, choose }: Props) {
  const { p, snapshot } = usePanel()
  const { title, files } = content
  useQuotaUpdates()
  const available = useMemo(() => snapshot && candidates(p, snapshot, files), [p, snapshot, files])
  const history = useMemo(() => workHistory(p), [p])
  const match = taskMatch(title, history)
  function suggest() {
    if (!available) return
    const now = Date.now()
    const options = people.flatMap((worker) => {
      const fit = match(worker)
      const queue = fit && available(worker, assigned, now)
      return fit && queue ? [{ worker, ...fit, ...queue }] : []
    })
    return options.sort(
      (a, b) =>
        b.score - a.score || a.rank - b.rank || Number(b.worker === assigned) - Number(a.worker === assigned),
    )[0]
  }
  const result = suggest()
  useWakeAt(result?.until ?? Infinity)
  if (!result) return null
  const { worker, account, from, status, excerpt } = result
  const selected = worker === assigned
  const label = agentLabel(
    p.workers.filter((w) => !w.archived),
    worker,
  )
  return (
    <section className="task-suggestion" aria-label="Agent match">
      <div className="rd-inline rd-space">
        <span className="rd-inline">
          {selected ? <Check size={15} aria-hidden /> : <UserRoundCheck size={15} aria-hidden />}
          <span>
            {selected ? 'Selected' : 'Suggested'} ·{' '}
            <strong>
              <bdi>{label}</bdi>
            </strong>
          </span>
        </span>
        {!selected && (
          <button
            key={JSON.stringify([worker.id, worker.missionVersion, worker.accountId, label, account])}
            className="rd-btn rd-mini"
            type="button"
            aria-label={['Choose ' + label, account].filter(Boolean).join(' · ')}
            onClick={() => {
              if (suggest()?.worker === worker) choose(worker.id)
            }}
          >
            Choose
          </button>
        )}
      </div>
      <div className="rd-muted">
        {worker.role && (
          <>
            <bdi>{worker.role}</bdi> ·{' '}
          </>
        )}
        {account && !from && (
          <>
            <bdi>{account}</bdi> ·{' '}
          </>
        )}
        Idle queue{status && ' · ' + status}
      </div>
      {from && (
        <div className="rd-muted">
          <bdi>{from}</bdi> → <bdi>{account}</bdi>
        </div>
      )}
      {excerpt && <WorkerGoalMatch match={excerpt} />}
    </section>
  )
}
