import { completionLabel } from '../messageDelivery'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ChartGantt,
  ChevronLeft,
  ChevronRight,
  History,
  Pause,
  Play,
  Radio,
  ScrollText,
  UsersRound,
  X,
} from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { ReplayEvidence } from './ReplayEvidence'
import type { MissionScope } from '../missions/scope'
import type { MissionProject } from '../missions/plan'
import { ReplayTasks, TaskSelection } from './ReplayTasks'
import { ReplaySequence } from './ReplaySequence'
import { ReplayTimeline } from './ReplayTimeline'
import { history, replaySteps } from './mapReplayHistory'
import { replayTaskKey, type TaskTrace } from './taskTrace'
import { mapPairs } from './mapPairs'
import { live } from '../model'
import { unique } from '../records'
import { useLocalText } from '../localDrafts'
import type { Panel } from '../types'
import type { Pair } from './connections'
import { directedMessage, type MapRequest } from './mapMessage'
import './map-replay.css'

type Cursor = {
  token: string
  playing: boolean
  following?: boolean
  selection: string
  task?: string
  watch?: string
}
type Filter = { selection: string; allowWaiting: boolean; conflict?: boolean }
const rates = ['0.5', '1', '2', '4']
const interval = 3200

export function useMapReplay(
  p: MissionProject,
  visible: Pair[],
  scope: MissionScope | undefined,
  open: (panel: Panel) => void,
  { selection, allowWaiting, conflict }: Filter,
) {
  const [cursor, setCursor] = useState<Cursor>()
  // A viewing preference for this replay only. It must not filter the
  // timeline, restart playback or stop following new exchanges.
  const [view, setView] = useState<'map' | 'pair' | 'sequence'>('map')
  const pairOnly = view === 'pair'
  const sequence = view === 'sequence'
  const speed = useLocalText('relay:map-replay-rate:v1')
  const rate = rates.includes(speed.text) ? speed.text : '1'
  const duration = interval / Number(rate)
  const trigger = useRef<HTMLButtonElement>(null)
  const play = useRef<HTMLButtonElement>(null)
  const activeStep = useRef<HTMLButtonElement>(null)
  const [arrival, arrive] = useState<string>()
  const find = useRef<() => void>(null)
  const restore = useRef(false)
  const active = !!cursor
  // If a selected agent goes away, never silently follow the entire team.
  const validScope =
    !!cursor &&
    !conflict &&
    cursor.selection === selection &&
    !p.activityStale &&
    !p.storageHold &&
    identifier(p.id) &&
    (!scope || unique(p.missions ?? [], scope.mission.id) === scope.mission)
  const all = useMemo(() => (validScope ? history(p, visible, scope) : []), [p, visible, scope, validScope])
  const task = cursor?.task
  const frames = useMemo(
    () => replaySteps(task ? all.filter((item) => item.taskKey === task) : all),
    [all, task],
  )
  const steps = useMemo(() => frames.flatMap((row, i) => (row.files || row.check ? [i] : [])), [frames])
  const watching =
    cursor?.watch && validScope && (!scope || scope.tasks.has(cursor.watch))
      ? unique(p.tasks, cursor.watch)
      : undefined
  const watched = watching && replayTaskKey(watching) === task ? watching : undefined
  const following = !!(
    cursor?.following &&
    validScope &&
    (!task || frames.length || (watched && live(watched)))
  )
  // A receipt can be older than the rendered window. Resolve the exact
  // history token before clearing pair and pending filters. No playback
  // or Follow until the user chooses it.
  function fromReceipt(receipt: MapRequest, nextSelection: string) {
    const frame = history(p, mapPairs(p, 'Messages', scope), scope).find(
      ({ message }) => message.id === receipt.id,
    )
    if (!frame) return false
    restore.current = false
    setCursor({ token: frame.token, playing: false, selection: nextSelection })
    arrive(receipt.frame)
    setView('sequence')
    return true
  }
  function trace(target: TaskTrace, nextSelection: string) {
    const first = target.follow
      ? undefined
      : history(p, mapPairs(p, 'Messages', scope), scope).find((item) => item.taskKey === target.taskKey)
    restore.current = false
    setCursor({
      token: first?.token ?? '',
      task: target.taskKey,
      watch: target.follow ? target.id : undefined,
      playing: false,
      following: target.follow,
      selection: nextSelection,
    })
  }
  function filter(key?: string) {
    const first = key ? all.find((item) => item.taskKey === key) : all[0]
    if (key && !first) return
    const token = frame && (!key || key === frame.taskKey) ? frame.token : first?.token
    setCursor({
      token: token ?? '',
      task: key,
      playing: false,
      following: !key && !first && allowWaiting,
      selection,
    })
  }
  const index = following
    ? frames.length - 1
    : cursor
      ? frames.findIndex((item) => item.token === cursor.token)
      : -1
  const frame = frames[index]
  const next = frames[index + 1]?.token
  const sent = frame && new Date(frame.message.at)
  const moment = sent?.toLocaleTimeString()
  const markSteps = steps.length > 0 && steps.length < frames.length && steps.length <= 64
  const position =
    frame &&
    [
      moment,
      frame.link.heading,
      frame.files && 'Files',
      frame.check && 'Task check',
      markSteps && 'Dots mark files and checks',
    ]
      .filter(Boolean)
      .join(' · ')
  const available =
    !p.activityStale &&
    !p.storageHold &&
    visible.some((pair) => pair.links.some((link) => link.message && directedMessage(link.message)))
  // A jump from the receipt back to the Map focuses the matching inspector
  // row. Only an explicit close should focus the Replay button instead.
  function dismiss(restoreFocus: boolean) {
    if (!cursor) return
    restore.current = restoreFocus
    arrive(undefined)
    setCursor(undefined)
    setView('map')
  }
  const close = () => dismiss(true)
  function seek(index: number, playing = false) {
    const item = frames[index]
    if (item) setCursor({ token: item.token, playing, selection, task })
  }
  function freeze() {
    if (following || cursor?.playing) seek(index)
  }
  function receipt() {
    if (!frame) return
    seek(index)
    open({ kind: 'message', id: frame.message.id })
  }
  useLayoutEffect(() => {
    if (active && arrival && activeStep.current) activeStep.current.focus({ preventScroll: true })
    else if (active) play.current?.focus()
    else if (restore.current) {
      trigger.current?.focus()
      restore.current = false
    }
  }, [active, arrival])
  // New snapshots during a turn should not keep restarting the clock.
  useEffect(() => {
    if (!cursor?.playing) return
    if (!frame) {
      setCursor({ ...cursor, playing: false })
      return
    }
    const stop = () => setCursor((current) => (current === cursor ? { ...cursor, playing: false } : current))
    document.addEventListener('visibilitychange', stop)
    // Let the final delivery play for a full interval as well. A timer
    // racing with a manual step or Close can't reopen the old exchange.
    const timer = window.setTimeout(() => {
      if (!next) return stop()
      setCursor((current) => (current === cursor ? { ...cursor, token: next } : current))
    }, duration)
    return () => {
      document.removeEventListener('visibilitychange', stop)
      clearTimeout(timer)
    }
  }, [cursor, !!frame, next, duration])

  const start = (beforeFit: () => void) =>
    !conflict &&
    (available || (allowWaiting && !p.activityStale && !p.storageHold)) && (
      <button
        ref={trigger}
        className="map-replay-start"
        type="button"
        title={available ? 'Replay visible messages' : 'Follow new messages'}
        aria-label={available ? 'Replay messages' : 'Follow new messages'}
        onClick={() => {
          beforeFit()
          const first = history(p, visible, scope)[0]
          setCursor({ token: first?.token ?? '', playing: false, following: !available, selection })
        }}
      >
        {available ? <History size={15} /> : <Radio size={15} />}
        <span>{available ? 'Replay' : 'Follow'}</span>
      </button>
    )
  const end = (
    <button
      type="button"
      ref={!frame ? play : undefined}
      className="map-replay-end"
      aria-label="Close replay"
      title="Close replay"
      onClick={close}
    >
      <X size={16} />
    </button>
  )
  const controls = cursor && (
    <div className="map-replay" role="group" aria-label="Message replay">
      <div className="map-replay-tools">
        <b>
          {following ? <Radio size={14} /> : <History size={14} />}
          {following ? 'Following' : 'Replay'}
        </b>
        {frame && (
          <>
            <button
              type="button"
              disabled={index <= 0}
              aria-label="Previous message"
              onClick={() => seek(index - 1)}
            >
              <ChevronLeft size={16} />
            </button>
            <button
              type="button"
              ref={play}
              aria-label={cursor.playing ? 'Pause replay' : 'Play messages'}
              className="map-replay-toggle"
              onClick={() => (cursor.playing ? seek(index) : seek(next ? index : 0, true))}
            >
              {cursor.playing ? <Pause size={14} /> : <Play size={14} />}
            </button>
            <button type="button" disabled={!next} aria-label="Next message" onClick={() => seek(index + 1)}>
              <ChevronRight size={16} />
            </button>
            <div className="map-replay-progress">
              <div className="replay-track">
                <input
                  type="range"
                  min={1}
                  max={frames.length}
                  value={index + 1}
                  aria-label="Message number"
                  aria-valuetext={index + 1 + ' of ' + frames.length}
                  aria-description={position}
                  title={position}
                  onPointerDown={freeze}
                  onKeyDown={(event) => {
                    if (
                      event.key.startsWith('Arrow') ||
                      ['Home', 'End', 'PageUp', 'PageDown'].includes(event.key)
                    )
                      freeze()
                  }}
                  onChange={(e) => seek(e.currentTarget.valueAsNumber - 1)}
                />
                {markSteps && (
                  <span className="replay-marks" aria-hidden>
                    {steps.map((step) => (
                      <i key={step} style={{ left: (100 * step) / (frames.length - 1) + '%' }} />
                    ))}
                  </span>
                )}
              </div>
              <span aria-hidden>
                <span style={{ minWidth: String(frames.length).length + 'ch' }}>{index + 1}</span> /{' '}
                {frames.length}
              </span>
            </div>
            <select
              className="map-replay-rate"
              aria-label="Replay speed"
              title={'Replay speed · ' + duration / 1000 + ' seconds per message'}
              value={rate}
              onChange={(e) => speed.setText(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') e.stopPropagation()
              }}
            >
              {rates.map((value) => (
                <option key={value} value={value}>
                  {value}×
                </option>
              ))}
            </select>
            <button
              type="button"
              className="map-replay-follow"
              aria-label="Follow latest message"
              aria-pressed={following}
              title={following ? 'Stop following' : 'Jump to the newest message and follow incoming ones'}
              onClick={() =>
                following
                  ? seek(index)
                  : setCursor({ token: '', playing: false, following: true, selection, task })
              }
            >
              <Radio size={14} />
              <span>Follow</span>
            </button>
          </>
        )}
        <button
          type="button"
          className="map-replay-pair"
          aria-pressed={pairOnly}
          aria-label="Pair only"
          title="Show only the current sender and recipient"
          aria-description="Shows the current sender and recipient on the map. The timeline keeps all messages in this view."
          onClick={() => setView(pairOnly ? 'map' : 'pair')}
        >
          <UsersRound size={15} aria-hidden />
          <span>Pair only</span>
        </button>
        <button
          type="button"
          className="map-replay-sequence"
          aria-label="Sequence diagram"
          aria-pressed={sequence}
          title={sequence ? 'Return to the map' : 'Show messages in order between agent columns'}
          onClick={() => setView(sequence ? 'map' : 'sequence')}
        >
          <ChartGantt size={15} aria-hidden />
          <span>Sequence</span>
        </button>
        {validScope && <ReplayTasks frames={all} selected={task} filter={filter} freeze={freeze} />}
        {end}
      </div>
      {task && validScope && (
        <TaskSelection
          task={frames[0]?.task ?? watched}
          clear={() => filter()}
          open={(id) => {
            freeze()
            open({ kind: 'task', id })
          }}
        />
      )}
      {frame ? (
        <button
          type="button"
          className="map-replay-message"
          onClick={receipt}
          onFocus={freeze}
          title="Open delivery receipt"
        >
          <span>
            <strong>
              <bdi>{frame.link.heading}</bdi>
            </strong>
            <time dateTime={sent.toISOString()} title={sent.toLocaleString()}>
              <span>{sent.toLocaleDateString([], { month: 'short', day: 'numeric' })} · </span>
              {moment}
            </time>
            <span title={'Current receipt · ' + frame.link.state}>
              {!frame.link.byUser && frame.message.completionRule
                ? completionLabel(frame.message) + ' · '
                : ''}
              {frame.link.state}
            </span>
          </span>
          <span className="map-replay-text" dir="auto">
            {frame.message.text}
          </span>
          <ScrollText size={16} aria-label="Open receipt" />
        </button>
      ) : following ? (
        <span role="status" className="map-replay-wait">
          {watched ? 'Waiting for messages about this task.' : 'Waiting for messages on this map.'}
        </span>
      ) : watched ? (
        <span role="status" className="map-replay-wait">
          No messages to show for this task.
        </span>
      ) : (
        <span role="status">
          This exchange is no longer available. Close replay to review current messages.
        </span>
      )}
      {frame && (
        <ReplayEvidence
          frame={frame}
          steps={steps}
          index={index}
          seek={seek}
          freeze={freeze}
          open={open}
          receipt={receipt}
        />
      )}
    </div>
  )
  const timeline = cursor && (
    <ReplayTimeline
      key={arrival}
      frames={frames}
      index={index}
      seek={seek}
      freeze={freeze}
      receipt={receipt}
      find={find}
    />
  )
  return {
    active,
    pairOnly,
    diagram:
      active && sequence ? (
        <ReplaySequence
          activeStep={activeStep}
          p={p}
          frames={frames}
          index={index}
          seek={seek}
          freeze={freeze}
          receipt={receipt}
        />
      ) : undefined,
    timeline,
    find,
    following,
    freeze,
    // The map draws one historical route. Only a confirmed delivery may
    // move along it, even if the user has pressed Play on a pending one.
    playback:
      cursor?.playing &&
      frame &&
      ['received', 'acted'].includes(frame.message.state) &&
      !frame.message.failed &&
      !frame.message.deliveryHold
        ? { token: frame.token, duration }
        : undefined,
    frame,
    controls,
    start,
    trace,
    fromReceipt,
    close,
    leave: () => dismiss(false),
    receipt,
  }
}
