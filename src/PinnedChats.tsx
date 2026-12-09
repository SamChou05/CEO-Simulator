import { useLayoutEffect, useRef, useState } from 'react'
import { PenLine } from 'lucide-react'
import { DockControls, validFrame, type DockFrame } from './DockControls'
import { agentLabels } from './agentLabel'
import { Avatar } from './Avatar'
import { useAttention } from './attention/useAttention'
import { draftKey, useDraftPresence, useLocalText } from './localDrafts'
import { status, statuses } from './model'
import { arrange, type Prefs } from './preferences'
import { unique, uniqueById } from './records'
import type { Project, Worker } from './types'
import type { Go } from './Work'
import './pinned-chats.css'

type Props = { p: Project; projects: Project[]; prefs: Prefs; active?: string; go: Go }

export function PinnedChats({ projects, p, prefs, active, go }: Props) {
  const pins = prefs.projectViews[p.id]?.pins
  if (!Array.isArray(pins) || !pins.length || unique(projects, p.id) !== p) return null
  return <Strip key={p.id} p={p} prefs={prefs} active={active} go={go} />
}

function placement(text: string): { end: boolean; frame?: DockFrame } {
  try {
    const value = text && JSON.parse(text)
    if (typeof value?.end === 'boolean' && (value.frame === undefined || validFrame(value.frame)))
      return value
  } catch {
    // Ignore malformed preferences until the strip is moved.
  }
  return { end: false }
}

function Strip({ p, prefs, active, go }: Omit<Props, 'projects'>) {
  const focus = useAttention([p])
  const { text, setText } = useLocalText('relay:pinned-chats:v1:' + p.id)
  const position = placement(text)
  const root = useRef<HTMLDivElement>(null)
  const [cursor, setCursor] = useState<string>()
  const ids = new Set(prefs.projectViews[p.id].pins)
  const uniqueWorkers = new Set(uniqueById(p.workers))
  const workers = arrange(p, prefs).filter(
    (w) => uniqueWorkers.has(w) && ids.has(w.id) && !focus.hidden(p, w),
  )
  const tags = new Map<string, string>()
  const labels = agentLabels(
    p.workers.filter((w) => !w.archived),
    tags,
  )
  const selected = workers.find((w) => w.id === active)
  const tab = workers.find((w) => w.id === cursor) ?? selected ?? workers[0]
  const order = JSON.stringify(workers.map((w) => w.id))
  useLayoutEffect(() => {
    const toolbar = root.current
    if (!toolbar) return
    // A reordered pin may move outside the scroll area while another
    // tab is open. Follow keyboard focus first, then the active chat.
    const focused = toolbar.querySelector('button:focus')
    if (!focused && selected) setCursor(undefined)
    const target = focused ?? toolbar.querySelector('[aria-current="true"]')
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected?.id, order, text])
  if (!workers.length) return null
  return (
    <DockControls
      end={position.end}
      frame={position.frame}
      save={(end, frame) => setText(JSON.stringify({ end, frame }))}
    >
      <div
        className="pinned-chats"
        role="toolbar"
        aria-label="Pinned chats"
        aria-description="Use Left and Right to move between chats. Reorder pinned agents in the project sidebar."
        aria-orientation="horizontal"
        ref={root}
        onBlur={(event) => {
          if (selected && !event.currentTarget.contains(event.relatedTarget)) setCursor(undefined)
        }}
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return
          const items = Array.from(event.currentTarget.querySelectorAll('button'))
          const i = items.findIndex((el) => el === event.target)
          if (i < 0) return
          const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: items.length - 1 }[event.key]
          if (typeof next !== 'number') return
          event.preventDefault()
          const target = items[(next + items.length) % items.length]
          target.focus({ preventScroll: true })
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }}
      >
        <div>
          {workers.map((w) => (
            <Chat
              key={w.id}
              p={p}
              worker={w}
              name={labels.get(w.id) ?? w.name}
              tag={tags.get(w.id)}
              active={selected === w}
              tab={tab === w}
              focus={() => setCursor(w.id)}
              open={() => {
                if (active !== w.id) go({ kind: 'thread', id: w.id }, p)
              }}
            />
          ))}
        </div>
      </div>
    </DockControls>
  )
}

function Chat({
  p,
  worker,
  name,
  tag,
  active,
  tab,
  focus,
  open,
}: {
  p: Project
  worker: Worker
  name: string
  tag?: string
  active: boolean
  tab: boolean
  focus: () => void
  open: () => void
}) {
  const draft = useDraftPresence([draftKey(p.id, worker.id)]) === '1'
  const state = status(p, worker)
  const summary = [p.activityStale && 'Last known', statuses[state], draft && 'Unsent draft']
    .filter(Boolean)
    .join(' · ')
  return (
    <button
      type="button"
      tabIndex={tab ? 0 : -1}
      aria-current={active || undefined}
      aria-label={'Open pinned chat with ' + name}
      aria-description={summary}
      title={name + ' · ' + summary}
      onFocus={focus}
      onClick={open}
    >
      <span>
        <Avatar skin={worker.skin} size={19} />
        <i className={'dot ' + state} />
      </span>
      <bdi>{worker.name}</bdi>
      {name !== worker.name && (
        <bdi>
          <span>· </span>
          {tag ?? name.slice(worker.name.length + 3)}
        </bdi>
      )}
      {draft && <PenLine size={12} aria-hidden />}
    </button>
  )
}
