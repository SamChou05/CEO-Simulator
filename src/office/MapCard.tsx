import { CircleAlert, Crown, GitBranch, MessageSquare, UsersRound } from 'lucide-react'
import { Avatar } from '../Avatar'
import { workGate } from '../attention/workGate.mjs'
import { missionWork, type MissionScope } from '../missions/scope'
import { currentTask, priorityIssue, status, statuses } from '../model'
import type { Panel, Project, Task, Worker } from '../types'
import './map-card.css'

type Props = {
  p: Project
  w: Worker
  scope?: MissionScope
  selected: boolean
  compact?: boolean
  onSelect: () => void
  open: (x: Panel) => void
}

// Forks can share the same worktree. A matching branch name alone says
// nothing about which agents see one another's uncommitted files.
export function checkoutGroup(p: Project, w: Worker): Worker[] {
  const cwd = w.cwd || p.cwd
  return [
    w,
    ...p.workers.filter((other) => !other.archived && other.id !== w.id && (other.cwd || p.cwd) === cwd),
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

export function MapCard({ p, w, scope, selected, compact, onSelect, open }: Props) {
  const task = currentTask(p, w)
  const mission = scope && missionLabel(scope, w, task)
  const state = status(p, w)
  const gate = workGate(p, task)
  const issue =
    priorityIssue(p.issues.filter((i) => i.worker === w.id)) ?? (gate?.direct ? gate.issue : undefined)
  const attention = !!issue || ['blocked', 'failed', 'interrupted'].includes(state)
  const paused = !w.run && (p.paused || w.queuePaused) && (state === 'idle' || state === 'queued')
  const phase = p.activityStale ? 'Offline' : paused ? 'Paused' : statuses[state]
  const title =
    task?.title ||
    (w.run ? (w.run.delivery ? 'Reviewing message' : 'Active turn') : w.role || 'No assignment')
  const group = checkoutGroup(p, w)
  const isolated = !!w.cwd && w.cwd !== p.cwd
  const branch = (isolated ? w.branch : p.branch) || 'No branch'
  const sharing = group.length > 1 ? 'shared ×' + group.length : isolated ? 'isolated' : 'solo'
  const checkout = [branch, sharing, ...group.slice(1).map((peer) => peer.name)].join(' · ')
  const details = [w.lead && 'Team lead', phase, issue?.title, mission, title, checkout]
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
        <span className="map-card-head">
          <Avatar skin={w.skin} size={compact ? 32 : 46} />
          <span className="map-card-identity">
            <span className="map-card-name">
              <strong dir="auto">{w.name}</strong>
              {w.lead && <Crown size={14} aria-hidden />}
            </span>
            <span className="map-card-state">
              {attention ? <CircleAlert size={13} aria-hidden /> : <i />}
              {phase}
            </span>
          </span>
        </span>
        <span className="map-card-task" dir="auto">
          {mission && !compact && <b>{mission} · </b>}
          {title}
        </span>
        <span className="map-card-checkout" title={checkout}>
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
