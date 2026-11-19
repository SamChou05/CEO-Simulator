import { useState, type DragEvent } from 'react'
import {
  CalendarClock,
  Camera,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  CircleDot,
  FileText,
  Mail,
  Mic,
  Plus,
  SquarePlay,
  Tag,
} from 'lucide-react'
import { stageNames, type DeskItem, type DeskViewProps } from './types'
import { useToday } from './deskDate'
import { useSession } from './data'
import './content.css'

const columns = [
  ['draft', CircleDashed],
  ['review', CircleDot],
  ['scheduled', CalendarClock],
  ['published', CheckCircle2],
] as const
const weekKey = 'relay:desks:content:week'
const lastDate = '9999-12-31'
const monthDay = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })
const fullDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'short', timeZone: 'UTC' })

// Publication dates are calendar days. Do arithmetic on the literal year,
// month and day so time zones and daylight saving never shift a post.
function shift(day: string, offset: number) {
  const d = new Date(day)
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

function weekStart(day: string) {
  return shift(day, -((new Date(day).getUTCDay() + 6) % 7))
}

function validDay(day: unknown) {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d\d-\d\d$/.test(day) &&
    day >= '0001-01-01' &&
    Number.isFinite(Date.parse(day)) &&
    shift(day, 0) === day
  )
}

function channelIcon(channel: string) {
  if (/^(youtube|video|tiktok|reels)$/.test(channel)) return SquarePlay
  if (/^(newsletter|email|substack)$/.test(channel)) return Mail
  if (/^(instagram|photo|pinterest)$/.test(channel)) return Camera
  if (/^(blog|article|website)$/.test(channel)) return FileText
  if (/^(podcast|audio)$/.test(channel)) return Mic
  return Tag
}

function Channel({ label }: { label: string }) {
  if (!label) return null
  const channel = label.trim().toLowerCase()
  const Icon = channelIcon(channel)
  const hue = Array.from(channel).reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0)
  return (
    <span className="cd-channel">
      <span style={{ color: `light-dark(hsl(${hue} 58% 38%), hsl(${hue} 68% 76%))` }}>
        <Icon size={14} />
      </span>
      {label}
    </span>
  )
}

function Stage({ stage }: { stage: string }) {
  const Icon = columns.find(([key]) => key === stage)?.[1] ?? CircleDashed
  return (
    <span className="cd-stage" data-stage={stage}>
      <Icon size={15} aria-hidden />
      {stageNames.content[stage]}
    </span>
  )
}

function usePostMoves(save: DeskViewProps['save'], field: 'date' | 'stage') {
  const [dragged, setDragged] = useState<DeskItem>()
  const [target, setTarget] = useState<string>()
  const [pending, setPending] = useState<string>()
  const [failure, setFailure] = useState<{ id: string; message: string }>()
  function clear() {
    setDragged(undefined)
    setTarget(undefined)
  }
  function source(post: DeskItem) {
    return {
      draggable: !pending,
      disabled: pending === post.id,
      onDragStart(e: DragEvent) {
        // Hold the exact revision the user picked up, even if another tab
        // edits that post before the drop. Never export post text.
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-relay-content', 'move')
        setDragged(post)
        setFailure(undefined)
      },
      onDragEnd: clear,
    }
  }
  function destination(value: string) {
    return {
      'data-drop': target === value || undefined,
      onDragOver(e: DragEvent) {
        if (!dragged) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setTarget(value === dragged[field] ? undefined : value)
      },
      onDragLeave(e: DragEvent) {
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return
        setTarget(undefined)
      },
      async onDrop(e: DragEvent) {
        if (!dragged) return
        clear()
        e.preventDefault()
        if (value === dragged[field]) return
        const next = { ...dragged, [field]: value }
        if (next.stage === 'scheduled' && !next.date) {
          setFailure({ id: next.id, message: 'Open the post and choose a date before scheduling.' })
          return
        }
        setPending(next.id)
        try {
          await save(next)
        } catch (error) {
          setFailure({
            id: next.id,
            message: error instanceof Error ? error.message : 'Could not move this post.',
          })
        } finally {
          setPending(undefined)
        }
      },
    }
  }
  function error(post: DeskItem) {
    return (
      failure?.id === post.id && (
        <span className="cd-error" role="alert">
          {failure.message}
        </span>
      )
    )
  }
  return { source, destination, error }
}

function Board({ items, open, create, save, today }: DeskViewProps & { today: string }) {
  const move = usePostMoves(save, 'stage')
  return (
    <section className="cd-board" aria-label="Editorial board">
      {columns.map(([stage]) => {
        const name = stageNames.content[stage]
        const posts = items
          .filter((p) => p.stage === stage)
          .sort((a, b) => {
            if (stage === 'published') return b.date.localeCompare(a.date) || b.updatedAt - a.updatedAt
            return (
              Number(!a.date) - Number(!b.date) || a.date.localeCompare(b.date) || b.updatedAt - a.updatedAt
            )
          })
        return (
          <section key={stage} aria-label={name} className="cd-lane" {...move.destination(stage)}>
            <h3>
              <Stage stage={stage} />
              <span className="cd-count">{posts.length}</span>
            </h3>
            {posts.map((post) => {
              const late = stage !== 'published' && !!post.date && post.date < today
              return (
                <button
                  key={post.id}
                  type="button"
                  className="cd-post"
                  onClick={() => open(post.id)}
                  {...move.source(post)}
                >
                  <strong>{post.title}</strong>
                  {!!post.body && <span className="cd-copy">{post.body.slice(0, 220)}</span>}
                  <span className="cd-meta">
                    <Channel label={post.label} />
                    {post.date ? (
                      <time
                        dateTime={post.date}
                        title={fullDate.format(new Date(post.date))}
                        data-late={late || undefined}
                      >
                        {late && 'Overdue · '}
                        {post.date === today
                          ? 'Today'
                          : (post.date.slice(0, 4) === today.slice(0, 4) ? monthDay : fullDate).format(
                              new Date(post.date),
                            )}
                      </time>
                    ) : (
                      <span>No date</span>
                    )}
                  </span>
                  {move.error(post)}
                </button>
              )
            })}
            <button
              type="button"
              className="cd-add"
              aria-label={'Add post to ' + name}
              onClick={() => create(stage === 'scheduled' ? { stage, date: today } : { stage })}
            >
              <Plus size={14} />
              Add post
            </button>
          </section>
        )
      })}
    </section>
  )
}

function Week({ items, open, create, save, today }: DeskViewProps & { today: string }) {
  const move = usePostMoves(save, 'date')
  const [selected, jump] = useSession<string>(weekKey, '', validDay)
  const anchor = selected || today
  const start = weekStart(anchor)
  const days = Array.from({ length: 7 }, (_, i) => shift(start, i)).filter((day) => !day.startsWith('+'))
  const end = days[days.length - 1]
  function row(day: string) {
    const date = day ? new Date(day) : null
    const posts = items.filter((p) => p.date === day)
    if (!date && !posts.length) return null
    return (
      <section key={day} className="cd-day" aria-label={day || 'No date'} {...move.destination(day)}>
        <h3>
          {date ? (
            <time dateTime={day} aria-current={day === today ? 'date' : undefined}>
              {dayName.format(date)} <strong>{date.getUTCDate()}</strong>
            </time>
          ) : (
            'No date'
          )}
        </h3>
        <div className="cd-entries">
          {posts.map((post) => (
            <button
              type="button"
              key={post.id}
              className="cd-entry"
              onClick={() => open(post.id)}
              {...move.source(post)}
            >
              <strong>{post.title}</strong>
              <Channel label={post.label} />
              <Stage stage={post.stage} />
              {move.error(post)}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="cd-plus"
          aria-label={day ? 'Add post for ' + day : 'Add undated post'}
          onClick={() => create({ date: day })}
        >
          <Plus size={16} />
        </button>
      </section>
    )
  }
  return (
    <section className="cd-week" aria-label="Publishing week">
      <div className="cd-toolbar">
        <h3 aria-live="polite">{fullDate.formatRange(new Date(start), new Date(end))}</h3>
        <div className="cd-step">
          <button
            type="button"
            aria-label="Previous week"
            disabled={start === '0001-01-01'}
            onClick={() => jump(shift(start, -7))}
          >
            <ChevronLeft size={16} />
          </button>
          <button type="button" onClick={() => jump('')}>
            Today
          </button>
          <button
            type="button"
            aria-label="Next week"
            disabled={end === lastDate}
            onClick={() => jump(shift(start, 7))}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <input
          type="date"
          min="0001-01-01"
          max={lastDate}
          aria-label="Jump to date"
          value={anchor}
          onChange={(e) => {
            if (e.target.validity.valid) jump(e.target.value)
          }}
        />
      </div>
      {days.map(row)}
      {row('')}
    </section>
  )
}

export function ContentDesk(props: DeskViewProps) {
  const today = useToday()
  return (
    <div className="content-desk">
      {props.view === 'calendar' ? <Week {...props} today={today} /> : <Board {...props} today={today} />}
    </div>
  )
}
