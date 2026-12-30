import { noCheckout } from '../../server/agent-modules.mjs'
import { createContext, memo, useContext, type CSSProperties } from 'react'
import {
  CircleAlert,
  CirclePause,
  Crown,
  GitBranch,
  MessageSquare,
  Tag,
  UserRound,
  UsersRound,
} from 'lucide-react'
import { Avatar } from '../Avatar'
import { fileDrop } from '../files/agentDrop'
import { agentTag, type DisplayWorker } from '../agentLabel'
import { modelHint, ModelHint } from './ModelHint'
import { turnActivity } from './TurnActivity'
import { useMapLook } from './MapAppearance'
import { MapCardLive, type ActivityViewer } from './MapCardLive'
import { MapCardExchange, type CardExchange } from './MapCardExchange'
import { accentStyle, senderColors, useMapAccents } from './mapAccents'
import { workGate } from '../attention/workGate.mjs'
import { missionWork, type MissionScope } from '../missions/scope'
import { currentTask, priorityIssue, status, statuses } from '../model'
import { accountLabels } from '../work/threadAccount'
import type { Account, Panel, Project, Task, Worker } from '../types'
import { cardEmphasis, type CardSettings } from './mapCardSettings'
import './map-card.css'

type Props = {
  p: Project
  w: DisplayWorker
  scope?: MissionScope
  selected: boolean
  compact?: boolean
  packed?: boolean
  settings?: CardSettings
  connection?: 'sender' | 'recipient' | 'cancel' | 'unavailable'
  inspectorId?: string
  exchange?: CardExchange
  motion?: boolean
  activity?: ActivityViewer
  freeze?: () => void
  onSelect: (worker: DisplayWorker, trigger?: HTMLButtonElement) => void
  open: (x: Panel) => void
}

type AccountLabel = { name?: string; problem?: string; description: string }
export const MapAccounts = createContext<{
  project?: Project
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
  return w.provider === 'claude' || noCheckout(w) ? null : w.cwd || p.cwd || undefined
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

export function missionLabel(scope: MissionScope, w: Worker, task?: Task) {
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

export const MapCard = memo(function MapCard({
  p,
  w,
  scope,
  selected,
  compact,
  packed,
  settings,
  connection,
  inspectorId,
  exchange: latest,
  activity,
  motion = false,
  freeze,
  onSelect,
  open,
}: Props) {
  const { accounts, lookup, project } = useContext(MapAccounts)
  const look = { ...useMapLook(), ...settings }
  const exchange = look.heading === 'exchange' ? latest : undefined
  const { get, sender } = useMapAccents()
  const accent = get(w.id)
  const stripe = look.messageColor === 'sender' ? sender(w.id) : accent?.color
  const style = stripe ? accentStyle(stripe) : undefined
  const paint = settings?.color
  const accentTitle = accent && ['Map label', accent.label, accent.color].filter(Boolean).join(' · ')
  const chip = accent && (
    <bdi className="map-card-label" title={accentTitle}>
      <Tag size={11} aria-hidden />
      <span dir="auto">{accent.label || accent.color}</span>
    </bdi>
  )
  const account = lookup?.(w)
  const label = w[agentTag]
  const identity = account?.description
  const task = currentTask(p, w)
  const mission = scope && missionLabel(scope, w, task)
  const stage = mission && (!compact || packed) && <b title={mission}>{mission}</b>
  const state = status(p, w)
  const running =
    look.heading === 'live' &&
    activity &&
    (p.demo ? state === 'working' : !!w.run) &&
    activity.workers.includes(w)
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
  const textOnly = w.provider === 'claude' || noCheckout(w)
  const showCheckout = look.checkout || textOnly
  const heading = look.heading === 'role' && w.role ? w.role : title
  const checkout = textOnly
    ? noCheckout(w)
      ? 'No checkout'
      : 'Text only · No checkout or tools'
    : [branch, sharing, ...group.slice(1).map((peer) => peer.name)].join(' · ')
  const hint = modelHint(p, w, accounts)
  const details = [
    heading !== title && heading,
    title,
    mission,
    w.lead && 'Team lead',
    paused ? statuses[state] : phase,
    queue,
    identity,
    hint?.label,
    issue?.title,
    checkout,
    accentTitle,
  ]
    .filter(Boolean)
    .join(' · ')
  const conversation = 'Open ' + w.name + ' conversation'
  const action =
    connection === 'cancel'
      ? 'Cancel connection for '
      : connection === 'unavailable'
        ? 'Unavailable for connections · '
        : connection
          ? 'Choose ' + connection + ' '
          : 'Focus '

  return (
    <div
      className="map-card"
      {...(inspectorId && !connection ? fileDrop(project ?? p, w.id) : {})}
      style={paint ? ({ ...style, '--card-color': senderColors[paint] } as CSSProperties) : style}
      data-stripe={stripe}
      data-emphasis={cardEmphasis(settings)}
      data-heading={look.heading}
      data-map-grid={look.grid}
      data-map-tone={look.tone}
      data-compact={compact}
      data-selected={selected}
      data-status={p.activityStale || paused ? 'idle' : state}
      data-attention={attention}
    >
      <button
        type="button"
        className="map-card-focus"
        aria-label={action + w.name}
        aria-controls={inspectorId}
        aria-description={
          inspectorId ? 'Enter opens the inspector. Escape returns here. ' + details : details
        }
        aria-pressed={connection ? undefined : selected}
        aria-disabled={connection === 'unavailable' || undefined}
        tabIndex={connection === 'unavailable' ? -1 : undefined}
        title={(connection ? action : '') + w.name + ' · ' + details}
        onClick={(event) => onSelect(w, inspectorId && event.detail === 0 ? event.currentTarget : undefined)}
      >
        {!exchange && !running && (
          <span className="map-card-task" dir="auto">
            {heading}
          </span>
        )}
        {queue && (
          <span className="map-card-pause" title={queue} aria-hidden>
            <CirclePause size={15} />
          </span>
        )}
        <span className="map-card-head">
          {look.avatars && (
            <Avatar
              motion={motion}
              action={motion && w.run ? turnActivity(p, w).action : undefined}
              size={compact ? 32 : 38}
              model={hint?.model}
              speed={hint?.speed}
              effort={hint?.effort}
            />
          )}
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
        {account && (look.account || account.problem) && (
          <span className="map-card-account" title={identity} data-warning={!!account.problem}>
            <UserRound size={12} aria-hidden />
            {account.name && <bdi>{account.name}</bdi>}
            {account.problem && <span>{account.problem}</span>}
          </span>
        )}
        {look.model && hint && <ModelHint hint={hint} />}
        {showCheckout ? (
          <span className="map-card-checkout" title={checkout}>
            {chip}
            {textOnly ? (
              <>
                <MessageSquare size={13} aria-hidden />
                <span>{noCheckout(w) ? 'No checkout' : 'Text only'}</span>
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
        ) : (
          <span aria-hidden className="map-card-footer">
            {chip}
          </span>
        )}
      </button>
      {running && <MapCardLive p={p} w={w} title={title} viewer={activity} />}
      {exchange && (
        <MapCardExchange key={exchange.frame.token} exchange={exchange} open={open} freeze={freeze} />
      )}
      <button
        type="button"
        className="map-card-chat"
        aria-label={conversation}
        title={conversation}
        onClick={() => open({ kind: 'thread', id: w.id })}
      >
        <MessageSquare size={15} aria-hidden />
        {!showCheckout && !accent && 'Chat'}
      </button>
    </div>
  )
})
