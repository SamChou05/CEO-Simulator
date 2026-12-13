import { createContext, useContext } from 'react'
import {
  CircleAlert,
  CirclePause,
  Crown,
  GitBranch,
  MessageSquare,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { Avatar } from '../Avatar'
import { agentTag, type DisplayWorker } from '../agentLabel'
import { modelHint, ModelHint } from './ModelHint'
import { workGate } from '../attention/workGate.mjs'
import { missionWork, type MissionScope } from '../missions/scope'
import { currentTask, priorityIssue, status, statuses } from '../model'
import { accountLabels } from '../work/threadAccount'
import type { Account, Panel, Project, Task, Worker } from '../types'
import './map-card.css'

type Props = {
  p: Project
  w: DisplayWorker
  scope?: MissionScope
  selected: boolean
  compact?: boolean
  onSelect: () => void
  open: (x: Panel) => void
}

type AccountLabel = { name?: string; problem?: string; description: string }
export const MapAccounts = createContext<{
  accounts?: Account[]
  lookup?: (w: Worker) => AccountLabel
}>({})

// Older hosts without a pool report only the single default account.
export function mapAccounts(p: Project, accounts?: Account[]) {
  const labels = accountLabels(p, accounts ?? [])
  if (!labels.visible) return
  return (w: Worker): AccountLabel => {
    const { label, name, problem, profile, mismatch } = labels.get(w)
    if (!profile) {
      if (!accounts && !mismatch && (w.accountId === undefined || w.accountId === 'default'))
        return { name: 'Default', description: 'Codex account · Default' }
      return { problem: mismatch ? 'Mismatch' : 'Unavailable', description: problem ?? 'Account unavailable' }
    }
    return {
      name: labels.mixed ? label + ' · ' + name : name,
      problem,
      description: [label + ' account', name, problem].filter(Boolean).join(' · '),
    }
  }
}

export function checkoutPath(p: Project, w: Worker) {
  return w.provider === 'claude' ? null : w.cwd || p.cwd || undefined
}

// Forks can share the same worktree. A matching branch name alone says
// nothing about which agents see one another's uncommitted files.
export function checkoutGroup(p: Project, w: Worker): Worker[] {
  const cwd = checkoutPath(p, w)
  if (cwd === null) return []
  if (!cwd) return [w]
  return [
    w,
    ...p.workers.filter((other) => !other.archived && other.id !== w.id && checkoutPath(p, other) === cwd),
  ]
}

function missionLabel(scope: MissionScope, w: Worker, task?: Task) {
  if (!scope.participants.has(w.id)) return 'Outside mission'
  const work = missionWork(scope, w, task)
  if (work === 'task') {
    const stage = scope.mission.steps.findIndex((step) => step?.task === task?.id)
    return stage < 0 ? 'Delegated' : 'Stage ' + (stage + 1)
  }
  if (work === 'input') return 'Prerequisite'
  if (work === 'other') return 'Other work'
  if (work === 'message') return 'Mission message'
}

// Pausing new starts does not stop an active turn or resolve its requests.
export function mapPauseLabel(p: Project, w: Worker) {
  if (p.activityStale) return
  return [w.queuePaused && 'Queue paused', p.paused && 'Project paused'].filter(Boolean).join(' · ')
}

export function MapCard({ p, w, scope, selected, compact, onSelect, open }: Props) {
  const { accounts, lookup } = useContext(MapAccounts)
  const account = lookup?.(w)
  const label = w[agentTag]
  const identity = account?.description
  const task = currentTask(p, w)
  const mission = scope && missionLabel(scope, w, task)
  const stage = mission && !compact && <b title={mission}>{mission}</b>
  const state = status(p, w)
  const gate = workGate(p, task)
  const issue =
    priorityIssue(p.issues.filter((i) => i.worker === w.id)) ?? (gate?.direct ? gate.issue : undefined)
  const attention = !!issue || ['blocked', 'failed', 'interrupted'].includes(state)
  const queue = mapPauseLabel(p, w)
  const paused = !w.run && !!queue && (state === 'idle' || state === 'queued')
  const phase = p.activityStale ? 'Offline' : paused ? 'Paused' : statuses[state]
  const title =
    task?.title ||
    (w.run ? (w.run.delivery ? 'Reviewing message' : 'Active turn') : w.role || 'No assignment')
  const group = checkoutGroup(p, w)
  const isolated = !!w.cwd && w.cwd !== p.cwd
  const branch = (isolated ? w.branch : p.branch) || 'No branch'
  const sharing = group.length > 1 ? 'shared ×' + group.length : isolated ? 'isolated' : 'solo'
  const textOnly = w.provider === 'claude'
  const checkout = textOnly
    ? 'Text only · No checkout or tools'
    : [branch, sharing, ...group.slice(1).map((peer) => peer.name)].join(' · ')
  const hint = modelHint(p, w, accounts)
  const details = [
    title,
    mission,
    w.lead && 'Team lead',
    paused ? statuses[state] : phase,
    queue,
    identity,
    hint?.label,
    issue?.title,
    checkout,
  ]
    .filter(Boolean)
    .join(' · ')
  const conversation = 'Open ' + w.name + ' conversation'

  return (
    <div
      className="map-card"
      data-compact={compact}
      data-selected={selected}
      data-status={p.activityStale || paused ? 'idle' : state}
      data-attention={attention}
    >
      <button
        type="button"
        className="map-card-focus"
        aria-label={'Focus ' + w.name}
        aria-description={details}
        aria-pressed={selected}
        title={w.name + ' · ' + details}
        onClick={onSelect}
      >
        <span className="map-card-task" dir="auto">
          {title}
        </span>
        {queue && (
          <span className="map-card-pause" title={queue} aria-hidden>
            <CirclePause size={15} />
          </span>
        )}
        <span className="map-card-head">
          <Avatar skin={w.skin} size={compact ? 32 : 38} model={hint?.model} />
          <span className="map-card-identity">
            <span className="map-card-name" title={w.name}>
              <strong dir="auto">{label?.name ?? w.name}</strong>
              {label && (
                <bdi className="map-card-id" dir="ltr">
                  {label.tag}
                </bdi>
              )}
              {w.lead && <Crown size={14} aria-hidden />}
              {!label && stage}
            </span>
            <span className="map-card-state">
              {attention ? <CircleAlert size={13} aria-hidden /> : <i />}
              {phase}
              {label && stage}
            </span>
          </span>
        </span>
        {account && (
          <span className="map-card-account" title={identity} data-warning={!!account.problem}>
            <UserRound size={12} aria-hidden />
            {account.name && <bdi>{account.name}</bdi>}
            {account.problem && <span>{account.problem}</span>}
          </span>
        )}
        {hint && <ModelHint hint={hint} />}
        <span className="map-card-checkout" title={checkout}>
          {textOnly ? (
            <>
              <MessageSquare size={13} aria-hidden />
              <span>Text only</span>
            </>
          ) : (
            <>
              <GitBranch size={13} aria-hidden />
              <span>{branch}</span>
              {compact
                ? group.length > 1 && (
                    <>
                      <UsersRound size={12} aria-hidden />
                      {group.length}
                    </>
                  )
                : ' · ' + sharing}
            </>
          )}
        </span>
      </button>
      <button
        type="button"
        className="map-card-chat"
        aria-label={conversation}
        title={conversation}
        onClick={() => open({ kind: 'thread', id: w.id })}
      >
        <MessageSquare size={15} aria-hidden />
      </button>
    </div>
  )
}
