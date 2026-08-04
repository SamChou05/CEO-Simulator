import { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  CalendarClock,
  ChevronRight,
  Inbox,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react'
import type { MissionSchedule } from '../../server/missions/schedules.mjs'
import type { DetailProps } from '../types'
import { day, outstanding, ScheduleDates, timing, upcoming } from './ScheduleDates'
import { ScheduleEditor, type Change } from './ScheduleEditor'
import { useScheduleLink, useScheduledTemplates, workflowIssue, type Library } from './useScheduledTemplates'
import './missions.css'
import './scheduleManagement.css'

type RowProps = { schedule: MissionSchedule; library: Library; now: number }

function stateOf(schedule: MissionSchedule, now: number) {
  if (schedule.state === 'paused') return 'Paused'
  if (schedule.state === 'completed') return 'Completed'
  return schedule.next && schedule.next.instant <= now ? 'Due' : 'Active'
}
function Row({
  schedule: s,
  library,
  now,
  selected,
  onClick,
}: RowProps & { selected: boolean; onClick: () => void }) {
  const link = useScheduleLink(library, s)
  const state = stateOf(s, now)
  return (
    <button className="sm-item" type="button" aria-current={selected} onClick={onClick}>
      <span className="sm-summary">
        <span className="sm-name">{link?.status === 'ready' ? link.template.name : workflowIssue(link)}</span>
        <span className="ms-muted">{s.next ? day(s.next.date) + ' · ' + s.rule.time : timing(s.rule)}</span>
        <span className="sm-meta">
          <span className="sm-state" data-state={state}>
            {state}
          </span>
          <span className="ms-muted">
            {link?.status === 'ready' ? (s.next ? s.rule.timeZone : '') : 'ID ' + s.id.slice(0, 8)}
          </span>
        </span>
      </span>
      <ChevronRight size={15} />
    </button>
  )
}

function Summary({
  schedule: s,
  library,
  now,
  edit,
  open,
  locked,
}: RowProps & { edit: (change: Change) => void; open: DetailProps['open']; locked: boolean }) {
  const link = useScheduleLink(library, s)
  const state = stateOf(s, now)
  const ready = link?.status === 'ready'
  const due = outstanding(s, now)
  const expired = s.state === 'paused' && s.rule.frequency === 'once' && !upcoming(s.rule, now, s).slots
  return (
    <div className="sm-section">
      <div>
        <span className="sm-state" data-state={state}>
          {state}
        </span>
        <h3 className="sm-workflow">{ready ? link.template.name : workflowIssue(link)}</h3>
        <p className="ms-muted">{timing(s.rule)}</p>
      </div>
      {!ready && link && (
        <p className="sm-caution">
          {library.available && library.templates.length
            ? 'Relink a saved workflow in this browser before launching.'
            : 'To launch, use the browser where you saved it or save a workflow in Templates and relink it here.'}{' '}
          Schedule ID {s.id.slice(0, 8)}.
        </p>
      )}
      {s.state === 'active' && s.next && (
        <>
          {state === 'Due' && (
            <div className="sm-note sm-pending ms-row ms-wrap">
              <div className="ms-fill">
                <strong>Review pending in Inbox</strong>
                {due ? (
                  <p>
                    {day(s.next.date)}
                    {s.next.date !== due ? ' through ' + day(due) : ''}. Missed dates are combined into one
                    review.
                  </p>
                ) : (
                  <p role="alert">
                    This browser can’t verify all pending dates. Check the range before deciding.
                  </p>
                )}
              </div>
              <button
                type="button"
                className="btn primary"
                disabled={locked}
                onClick={() =>
                  open({ kind: 'missions', tab: 'scheduled', id: s.id, scheduleRevision: s.revision })
                }
              >
                Open review
                <ChevronRight size={15} />
              </button>
            </div>
          )}
          {due !== undefined && (!due || s.rule.frequency !== 'once') && (
            <ScheduleDates rule={s.rule} preview={upcoming(s.rule, now, s)} />
          )}
        </>
      )}
      {expired && (
        <p className="sm-note">The one-time date has passed. Edit the timing to schedule another review.</p>
      )}
      {s.state === 'completed' && (
        <p className="sm-note">
          This schedule ended{s.through ? ' on ' + day(s.through) : ''}. Edit the timing to schedule another
          review.
        </p>
      )}
      {s.state === 'paused' && !expired && (
        <p className="ms-muted">No reminders while paused. Resume to see the next available date.</p>
      )}
      <div className="sm-actions">
        <button className="btn" disabled={!ready || locked} onClick={() => edit({ mode: 'edit', base: s })}>
          <Pencil size={14} />
          Edit timing
        </button>
        {s.state === 'active' && (
          <button className="btn" disabled={locked} onClick={() => edit({ mode: 'pause', base: s })}>
            <Pause size={14} />
            Pause
          </button>
        )}
        {s.state === 'paused' && !expired && (
          <button
            className="btn"
            disabled={!ready || locked}
            onClick={() => edit({ mode: 'resume', base: s })}
          >
            <Play size={14} />
            Resume
          </button>
        )}
        <button
          className="btn"
          disabled={locked || !library.available || !library.templates.length}
          onClick={() => edit({ mode: 'relink', base: s })}
        >
          <RefreshCw size={14} />
          Relink
        </button>
        <button className="btn ms-danger" disabled={locked} onClick={() => edit({ mode: 'remove', base: s })}>
          <Trash2 size={14} />
          Remove
        </button>
      </div>
    </div>
  )
}

type View = { id: string } | { change: Change }
export function ScheduleManager({ p, panel, act, open, close, foreground }: DetailProps) {
  const schedules = p.missionSchedules ?? []
  const library = useScheduledTemplates(p.id)
  const [view, setView] = useState<View | undefined>(() => {
    if (panel.id) return { id: panel.id }
    if (!panel.source) return
    const linked = schedules.find((s) => s.templateId === panel.source)
    return linked ? { id: linked.id } : { change: { mode: 'create', templateId: panel.source } }
  })
  const [saving, setSaving] = useState(false)
  const posting = useRef(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<{ id: string; revision?: number; removed: boolean }>()
  const editor = useRef<HTMLDivElement>(null)
  const items = useRef<HTMLDivElement>(null)
  const now = Date.now()
  const change = view && 'change' in view ? view.change : undefined
  const id = view && 'id' in view ? view.id : change?.base?.id
  const active = schedules.find((s) => s.id === id)
  const acknowledged = schedules.find((s) => s.id === pending?.id)
  const locked =
    !!pending &&
    (pending.removed ? !!acknowledged : !acknowledged || pending.revision === acknowledged.revision)
  useLayoutEffect(() => {
    if (pending && !locked) setPending(undefined)
  }, [pending, locked])
  const canAdd =
    library.available &&
    library.templates.some((t) => !schedules.some((s) => s.templateId === t.id)) &&
    schedules.length < 100
  const mobileBack = view && !change?.base && (
    <button type="button" className="sm-list-back ms-link" disabled={saving} onClick={() => show()}>
      <ArrowLeft size={15} />
      All schedules
    </button>
  )

  function show(next?: View) {
    if (posting.current) return
    setView(next)
    setNotice('')
    setError('')
  }
  useLayoutEffect(() => {
    if (foreground === false) return
    const target = view ? editor.current : items.current
    if (target && target.getClientRects().length) {
      target.scrollTop = 0
      const select = change && target.querySelector<HTMLSelectElement>('select:not(:disabled)')
      const first = select || target.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ;(first || target).focus({ preventScroll: true })
    }
  }, [view])
  useLayoutEffect(() => {
    if (error && foreground !== false && editor.current) {
      editor.current.scrollTop = 0
      editor.current.focus({ preventScroll: true })
    }
  }, [error])
  async function save(type: string, data: Record<string, unknown>, message: string) {
    if (!change || posting.current || p.demo || foreground === false) return
    posting.current = true
    setSaving(true)
    setError('')
    try {
      const savedId: string = await act(type, data)
      const removed = change.mode === 'remove'
      setPending({ id: savedId, revision: change.base?.revision, removed })
      setNotice(message)
      setView(removed ? undefined : { id: savedId })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not confirm this change. Refresh before retrying.')
    } finally {
      posting.current = false
      setSaving(false)
    }
  }
  const selected = active ?? (!view ? schedules[0] : undefined)
  return (
    <div
      className="missions sm-manager"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && change && !e.nativeEvent.isComposing && !e.defaultPrevented) {
          e.preventDefault()
          show(change.base ? { id: change.base.id } : undefined)
        }
      }}
    >
      <div className="ms-row ms-head">
        <span className="ms-symbol">
          <CalendarClock size={20} />
        </span>
        <div className="ms-fill">
          <h2>Scheduled reviews</h2>
          <p className="ms-muted ms-truncate" title={p.cwd}>
            {p.name}
          </p>
        </div>
        <button type="button" className="icon-btn" onClick={close} aria-label="Close">
          <X size={17} />
        </button>
      </div>
      <div className="sm-intro">
        <Inbox size={18} />
        <span>
          <strong>Every launch needs your approval.</strong> Missed dates appear as one review in Inbox.
        </span>
      </div>
      {p.demo ? (
        <div className="ms-empty">
          Open a repository to schedule reviews. Demo projects cannot schedule work.
        </div>
      ) : (
        <>
          <div className="sm-feedback" role="status">
            {notice}
            {locked ? ' Waiting for updated schedules.' : ''}
          </div>
          <div className="sm-columns" data-detail={!!view}>
            <div className="sm-list" aria-label="Project schedules" role="region" tabIndex={-1} ref={items}>
              <div className="sm-list-head">
                <strong>Schedules ({schedules.length})</strong>
                <button
                  className="btn"
                  disabled={!canAdd || saving || locked || change?.mode === 'create'}
                  onClick={() => show({ change: { mode: 'create' } })}
                >
                  <Plus size={15} />
                  New schedule
                </button>
              </div>
              {!library.available ? (
                <p className="sm-caution">New schedules require persistent browser storage.</p>
              ) : !library.templates.length ? (
                <p className="ms-muted">
                  No saved workflows in this browser. Save one in the planner under Templates.
                </p>
              ) : !canAdd ? (
                <p className="ms-muted">
                  {schedules.length >= 100
                    ? 'This project has 100 schedules.'
                    : 'All saved workflows are scheduled.'}
                </p>
              ) : null}
              {schedules.map((s) => (
                <Row
                  key={s.id}
                  schedule={s}
                  library={library}
                  now={now}
                  selected={s.id === selected?.id}
                  onClick={() => show({ id: s.id })}
                />
              ))}
              {!schedules.length && <p className="ms-muted">No scheduled reviews yet.</p>}
            </div>
            <div className="sm-detail" ref={editor} role="region" aria-label="Schedule details" tabIndex={-1}>
              {mobileBack}
              {error && (
                <p className="sm-caution" role="alert">
                  {error}
                </p>
              )}
              {change ? (
                <ScheduleEditor
                  key={change.mode}
                  library={library}
                  change={change}
                  schedules={schedules}
                  busy={saving || locked}
                  cancel={() => show(change.base ? { id: change.base.id } : undefined)}
                  save={save}
                />
              ) : selected ? (
                <Summary
                  library={library}
                  schedule={selected}
                  open={open}
                  now={now}
                  edit={(next) => show({ change: next })}
                  locked={locked}
                />
              ) : view ? (
                <p>
                  {pending?.id === id
                    ? 'Waiting for the saved schedule.'
                    : 'This schedule is no longer available.'}
                </p>
              ) : (
                <div className="ms-empty">
                  <CalendarClock size={28} />
                  <h3>Schedule a workflow review</h3>
                  <p className="ms-muted">
                    Choose a saved template and a date. Review it once, daily or weekly.
                  </p>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
