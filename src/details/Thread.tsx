import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUp,
  BookmarkPlus,
  Check,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CirclePlus,
  ClipboardList,
  Clock3,
  Crown,
  Ellipsis,
  FileText,
  GitFork,
  ListPlus,
  LoaderCircle,
  MessageSquare,
  Network,
  Pause,
  Pencil,
  Play,
  Plus,
  Quote,
  RefreshCw,
  Send,
  Square,
  Terminal,
} from 'lucide-react'
import { codexStatus } from '../codexStatus'
import { Avatar } from '../Avatar'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { Checkout } from './AgentRows'
import { deliveryLabel } from '../messageDelivery'
import { markRepliesRead } from '../office/unread'
import { useChatDraft, useLocalText } from '../localDrafts'
import { planningReplies } from '../proposalSearch'
import { blocksWorker, priorityIssue, currentTask, by as byId, label as name } from '../model'
import type { Worker, Task, Panel, Log, Project, Snapshot } from '../types'
import type { UsageSnapshot } from '../usage/Usage'
import { usePanel } from './context'
import { Rich, Head } from './Panel'
import { WorkerGoal } from './WorkerGoal'
import { date, time, kinds } from './format'
import { active, done, TaskRow, Delegation } from './TaskRows'
import { NoteEditor } from './NoteEditor'
import { useThreadFind } from './ThreadFind'
import { useReplyReference } from './ReplyReference'

function ThreadActivity({ w }: { w: Worker }) {
  const { p, open, panel } = usePanel()
  const events = p.events.filter((e) => e.worker === w.id)
  const focus = useRef<HTMLDivElement>(null)
  const selected = panel.source && events.find((e) => e.id === panel.source || e.ref === panel.source)
  useLayoutEffect(() => {
    focus.current?.scrollIntoView({ block: 'center' })
  }, [panel.source])
  function target(e: Log): Panel | undefined {
    if (!e.ref) return
    if (p.messages.some((m) => m.id === e.ref)) return { kind: 'message', id: e.ref }
    if (p.tasks.some((t) => t.id === e.ref)) return { kind: 'task', id: e.ref }
    if (p.issues.some((i) => i.id === e.ref)) return { kind: 'issue', id: e.ref }
    if (p.notes.some((n) => n.id === e.ref)) return { kind: 'brief', id: e.ref }
    if (w.chat.some((c) => c.id === e.ref)) return { kind: 'thread', id: w.id, source: e.ref }
  }
  return (
    <div className="rd-stack">
      {!events.length && <span className="rd-muted">Activity will appear here as this thread works.</span>}
      {events.map((e) => {
        const link = target(e)
        const Icon =
          e.kind === 'command'
            ? Terminal
            : e.kind === 'file'
              ? FileText
              : e.kind === 'task'
                ? ClipboardList
                : e.kind === 'issue'
                  ? CircleAlert
                  : MessageSquare
        return (
          <div
            className={'rd-stack rd-tight' + (selected === e ? ' rd-highlight' : '')}
            key={e.id}
            data-find-row
            ref={selected === e ? focus : null}
          >
            <div className="rd-inline rd-space">
              <span className="rd-muted rd-inline">
                <Icon size={14} />
                {date(e.at)}
              </span>
              {link && (
                <button className="rd-link" onClick={() => open(link)}>
                  Open
                  <ChevronRight size={12} />
                </button>
              )}
            </div>
            <p data-find-text>{e.text}</p>
            {e.detail && (
              <details className="rd-output" open={selected === e}>
                <summary>Details</summary>
                <code className="rd-copy" data-find-text>
                  {e.detail}
                </code>
              </details>
            )}
          </div>
        )
      })}
    </div>
  )
}

function QueuedTask({ task, index }: { task: Task; index: number }) {
  const { open, run, busy } = usePanel()
  const [confirm, setConfirm] = useState<{ version?: string }>()
  if (confirm && confirm.version !== task.assignmentVersion) setConfirm(undefined)
  return (
    <div className="rd-queued-row">
      <div className="rd-inline rd-tight">
        <span className="rd-muted">{index + 1}</span>
        <button
          className="rd-fill rd-queue-title"
          title="View task"
          onClick={() => open({ kind: 'task', id: task.id })}
        >
          <span className="rd-fill">{task.title}</span>
          <ChevronRight size={14} />
        </button>
      </div>
      <div className="rd-inline rd-wrap rd-tight">
        {confirm ? (
          <>
            <span className="rd-fill rd-muted">Remove this task?</span>
            <button className="rd-btn rd-mini" onClick={() => setConfirm(undefined)}>
              Keep
            </button>
            <button
              className="rd-danger rd-mini"
              disabled={busy}
              onClick={() =>
                run('cancel', {
                  id: task.id,
                  queuedOnly: true,
                  worker: task.worker,
                  expectedAssignmentVersion: confirm.version,
                })
              }
            >
              Confirm cancellation
            </button>
          </>
        ) : (
          <>
            <button
              className="rd-link"
              disabled={busy}
              onClick={() => open({ kind: 'task', id: task.id, tab: 'edit' })}
            >
              <Pencil size={13} />
              Edit
            </button>
            {index > 0 && (
              <button
                className="rd-link"
                title={'Move to front · ' + task.title}
                disabled={busy}
                onClick={() => run('prioritize', { id: task.id, worker: task.worker })}
              >
                <ArrowUp size={14} />
                Move to front
              </button>
            )}
            <span className="rd-fill" />
            <button
              className="rd-link rd-warn"
              disabled={busy}
              onClick={() => setConfirm({ version: task.assignmentVersion })}
            >
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// Only explain the front of the queue. Don't promise that connecting will
// start work while a more specific hold still needs attention.
function queueWait(p: Project & { usage?: UsageSnapshot }, task: Task, snapshot?: Snapshot, shown?: string) {
  const gate = workGate(p, task)
  if (gate && gate.issue.id === shown) return
  if (gate) return gateAction(p, gate)
  const shared = delegatedWait(p, task)
  if (shared) return { hint: shared.text, label: 'Open blocking task', panel: shared.panel }
  if (task.waitReason) return { hint: task.waitReason }
  const hold = p.usage?.waits?.find((row) => row.worker === task.worker && row.task === task.id)
  if (hold) return { hint: hold.reason, label: 'Usage & limits', panel: { kind: 'usage' } }
  if (p.paused) return { hint: 'The project queue is paused.' }
  if (byId(p, task.worker)?.queuePaused) return
  if (p.demo || !snapshot) return
  const hint = codexStatus(snapshot).queue
  if (hint) return { label: 'Connection settings', panel: { kind: 'settings', tab: 'account' }, hint }
}

export function Thread({ w }: { w: Worker }) {
  const { p, panel, open, run, busy, foreground, snapshot } = usePanel()
  const tabs = ['Chat', 'Tasks', 'Messages', 'Activity']
  const [tab, setTab] = useState(tabs.find((v) => v.toLowerCase() === panel.tab?.toLowerCase()) || 'Chat')
  const modSend = useLocalText('relay:send').text === 'mod'
  const [menu, setMenu] = useState(false)
  const [saving, setSaving] = useState('')
  const [confirmArchive, setConfirmArchive] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const focus = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const pinned = useRef(!panel.source)
  const find = useThreadFind(tab, area, composer, pinned)
  const tasks = p.tasks.filter((t) => t.worker === w.id)
  const queued = tasks.filter((t) => t.status === 'queued')
  const issue = priorityIssue(p.issues.filter((i) => i.worker === w.id))
  const current = currentTask(p, w)
  const teammate = p.messages.find(
    (m) => m.from === w.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  const running = !!w.run || !!(p.demo && current && active(current))
  const offline = !running && !p.demo && snapshot ? codexStatus(snapshot).queue : undefined
  const paused = w.queuePaused || p.paused
  const queueHint =
    !running && paused ? (w.queuePaused ? 'Agent queue paused.' : 'Project queue paused.') : offline
  const draft = useChatDraft(p.id, w.id, running, w.run?.turn)
  const { text, setText, temporary, queueNext, retry, changed } = draft
  const retryLabel = retry === 'steer' ? 'steering message' : retry === 'queue' ? 'queued task' : 'assignment'
  const inbox = p.messages.filter((m) => m.to === w.id || m.from === w.id)
  const byMessage = new Map(inbox.map((m) => [m.id, m]))
  const proposals = new Map(
    tasks.flatMap((task) => (task.proposal?.message ? [[task.proposal.message, task] as const] : [])),
  )
  const isPlanning = planningReplies(p)
  const chatIds = new Set<string>()
  const replies = new Map<string, string>()
  const canCite = !w.archived && p.workers.filter((worker) => worker.id === w.id).length === 1
  for (const c of w.chat) {
    // A duplicate item ID cannot identify one particular source.
    if (chatIds.has(c.id)) replies.delete(c.id)
    else if (
      canCite &&
      c.role === 'agent' &&
      c.completedReply === true &&
      !('planningReply' in c && c.planningReply) &&
      c.id &&
      !isPlanning(w, c) &&
      !proposals.has(c.id) &&
      c.text.trim()
    )
      replies.set(c.id, c.text)
    chatIds.add(c.id)
  }
  const reference = useReplyReference(w.id, replies, tab === 'Chat')
  const chat = [
    ...w.chat,
    ...inbox
      .filter((m) => !chatIds.has(m.id) && (m.from === w.id || m.state !== 'sent'))
      .map((m) => ({
        id: m.id,
        role: 'peer',
        text: m.text,
        at: m.from === w.id ? m.at : m.receivedAt || m.at,
      })),
  ].sort((a, b) => a.at - b.at)
  const tick = p.events.find((e) => e.worker === w.id)
  const muted = !running && !!issue && blocksWorker(issue)
  const front = !running && !w.archived && !(current && active(current)) ? queued[0] : undefined
  const wait =
    front && !muted && teammate?.task !== front.id ? queueWait(p, front, snapshot, issue?.id) : undefined
  // Keep the task clickable even on short screens, where the pinned
  // assignment strip is hidden to preserve space for the conversation.
  const preview = !chat.length || wait ? front : undefined
  const transitioning = !!w.run && (!w.run.turn || w.run.checking || w.run.finishing || !!w.run.stop)
  const unavailable = changed || (!retry && !queueNext && (muted || transitioning))
  const waitingOn = w.run?.stop
    ? 'Stopping…'
    : w.run?.checking
      ? 'Checking code…'
      : w.run?.finishing
        ? 'Recording results…'
        : 'Connecting…'
  const last = chat.at(-1)
  useLayoutEffect(() => {
    if (tab !== 'Chat') return
    if (panel.source && focus.current) {
      focus.current.scrollIntoView({ block: 'center' })
      pinned.current = false
    } else if (area.current) {
      const overflow = area.current.scrollHeight - area.current.clientHeight
      pinned.current = overflow <= 0 || overflow > 95 || !!w.run
      area.current.scrollTop = pinned.current ? overflow : 0
    }
  }, [tab, panel.source])
  useLayoutEffect(() => {
    if (!find.active && tab === 'Chat' && area.current && pinned.current)
      area.current.scrollTop = area.current.scrollHeight
  }, [last?.text, chat.length, tab, foreground, preview?.id, wait?.hint])
  // A covered panel stays mounted in the back stack. Mark replies only
  // when the conversation and its newest content are actually visible.
  function markVisibleReplies() {
    const el = area.current
    if (
      tab === 'Chat' &&
      foreground !== false &&
      !document.hidden &&
      el &&
      !el.closest('[inert], [aria-hidden="true"]') &&
      el.getClientRects().length &&
      el.scrollHeight - el.scrollTop - el.clientHeight < 48
    )
      markRepliesRead(p, w)
  }
  useLayoutEffect(() => {
    if (tab !== 'Chat') return
    markVisibleReplies()
    document.addEventListener('visibilitychange', markVisibleReplies)
    return () => document.removeEventListener('visibilitychange', markVisibleReplies)
  })
  useEffect(() => {
    if (find.active) setMenu(false)
  }, [find.active])
  useEffect(() => {
    if (!menu) return
    function hide(e: PointerEvent) {
      if (!popover.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('pointerdown', hide)
    return () => document.removeEventListener('pointerdown', hide)
  }, [menu])
  const send = () => {
    if (busy || !text.trim() || unavailable) return
    const intent = draft.submit()
    if (!intent) return
    const { key, mode, turn } = intent
    const data =
      mode === 'steer'
        ? { key, worker: w.id, text, expectedTurnId: turn }
        : { key, worker: w.id, title: text, ...(mode === 'queue' && { next: true }) }
    run(mode === 'steer' ? 'chat' : 'task', data, () => {
      find.dismiss()
      pinned.current = true
      if (!queueNext) {
        setTab('Chat')
        if (area.current) area.current.scrollTop = area.current.scrollHeight
      }
      composer.current?.focus()
    })
  }
  const quote = (bubble: Element | null, message: Worker['chat'][number]) => {
    const selection = window.getSelection()
    const selected =
      selection &&
      !selection.isCollapsed &&
      bubble?.contains(selection.anchorNode) &&
      bubble.contains(selection.focusNode)
        ? selection.toString().trim()
        : ''
    const source = message.role === 'user' ? 'You' : w.name
    const snippet = (selected || message.text).replace(/^/gm, '> ')
    const next = (text ? text.trimEnd() + '\n\n' : '') + '> ' + source + ' wrote\n' + snippet + '\n\n'
    setText(next)
    requestAnimationFrame(() => {
      composer.current?.focus()
      composer.current?.setSelectionRange(next.length, next.length)
      if (composer.current) composer.current.scrollTop = composer.current.scrollHeight
    })
  }
  const compose = () => open({ kind: 'message', worker: w.id })
  function changeQueue(paused: boolean) {
    setMenu(false)
    run('pauseWorker', { worker: w.id, paused, expectedRevision: w.queueRevision ?? 0 })
  }
  return (
    <>
      <Head
        icon={<Avatar skin={w.skin} size={39} />}
        title={
          <span className="rd-inline">
            <span className="rd-ellipsis">{w.name}</span>
            {w.lead && <Crown size={15} color="#d19415" />}
          </span>
        }
        detail={p.demo ? 'Demo · Simulated agent · ' + w.role : w.role}
        actions={
          <div className="rd-menu rd-inline" ref={popover}>
            {find.button}
            <button
              className="rd-icon"
              title="Thread options"
              aria-expanded={menu}
              onClick={() => setMenu(!menu)}
            >
              <Ellipsis size={19} />
            </button>
            {menu && (
              <div className="rd-popup">
                {!w.archived && (
                  <>
                    <button onClick={() => open({ kind: 'worker', id: w.id })}>
                      <Pencil size={15} />
                      Edit agent
                    </button>
                    <button onClick={() => open({ kind: 'worker', worker: w.id })}>
                      <GitFork size={15} />
                      Fork thread
                    </button>
                    <button onClick={compose}>
                      <Send size={15} />
                      Send to a teammate
                    </button>
                    {!w.queuePaused && (
                      <button
                        disabled={busy}
                        title="Hold new assignments and incoming messages. Active work continues."
                        onClick={() => changeQueue(true)}
                      >
                        <Pause size={15} />
                        Pause agent queue
                      </button>
                    )}
                    {!p.demo && (
                      <button
                        onClick={() => {
                          setMenu(false)
                          open({ kind: 'terminal', worker: w.id })
                        }}
                      >
                        <Terminal size={15} />
                        Open terminal
                      </button>
                    )}
                    {w.codex && (
                      <button
                        disabled={running || busy}
                        onClick={() => {
                          setMenu(false)
                          run('sync', { id: w.id })
                        }}
                      >
                        <RefreshCw size={15} />
                        Refresh from Codex
                      </button>
                    )}
                    <button
                      className="rd-warn"
                      onClick={() => {
                        setMenu(false)
                        setConfirmArchive(true)
                      }}
                    >
                      <Archive size={15} />
                      Archive thread
                    </button>
                  </>
                )}
                {w.archived && (
                  <button
                    onClick={() => {
                      setMenu(false)
                      run('restore', { id: w.id })
                    }}
                  >
                    <ArchiveRestore size={15} />
                    Restore thread
                  </button>
                )}
              </div>
            )}
          </div>
        }
      />
      <Checkout worker={w} withModel />
      <WorkerGoal worker={w} />
      <div className="rd-tabs rd-thread-tabs">
        {tabs.map((item) => (
          <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </div>
      {find.bar}
      {w.queuePaused && !w.archived && (
        <div className="rd-strip rd-inline rd-tight" role="status">
          <span className="rd-fill rd-stack rd-tight">
            <strong>Agent queue paused</strong>
            <span className="rd-muted">
              {p.paused
                ? 'The project queue is also paused.'
                : running
                  ? 'Active work continues. New tasks and messages wait.'
                  : 'New tasks and incoming messages wait.'}
            </span>
          </span>
          <button
            className="rd-btn rd-mini"
            disabled={busy}
            onClick={() => changeQueue(false)}
            aria-label="Resume agent queue"
          >
            <Play size={13} /> Resume
          </button>
        </div>
      )}
      {confirmArchive && (
        <div className="rd-strip rd-inline">
          <span className="rd-fill">
            Archive {w.name}
            {!p.demo && w.codex ? ' in Codex' : ''}?
          </span>
          <button className="rd-btn rd-mini" onClick={() => setConfirmArchive(false)}>
            Keep
          </button>
          <button
            className="rd-danger rd-mini"
            disabled={busy}
            onClick={() => run('archive', { id: w.id }, () => setConfirmArchive(false))}
          >
            Archive
          </button>
        </div>
      )}
      {issue && (
        <div className="rd-strip">
          <button className="rd-row rd-callout" onClick={() => open({ kind: 'issue', id: issue.id })}>
            <CircleAlert size={16} />
            <span className="rd-fill">{issue.title}</span>
            <ChevronRight size={15} />
          </button>
        </div>
      )}
      {tab === 'Chat' && current && current !== preview && (
        <div className="rd-strip rd-stack rd-current">
          <TaskRow task={current} />
          <Delegation compact task={current} />
        </div>
      )}
      <div
        className="rd-body"
        ref={area}
        onScroll={(e) => {
          if (find.active) return
          const el = e.currentTarget
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
          if (pinned.current) markVisibleReplies()
        }}
      >
        {tab === 'Chat' && (
          <>
            {teammate && (
              <button className="rd-row" onClick={() => open({ kind: 'message', id: teammate.id })}>
                <CircleHelp size={15} />
                <span className="rd-fill">
                  Waiting on {name(p, teammate.to)} · {teammate.text}
                </span>
                <ChevronRight size={14} />
              </button>
            )}
            {!chat.length && !running && !current && !queued.length && !issue && !teammate && !w.archived && (
              <div className="rd-empty">
                <Avatar skin={w.skin} size={52} />
                {paused ? (
                  <>
                    <h3>Queue an assignment</h3>
                    <p className="rd-muted">You can add tasks now. They’ll wait until the queue resumes.</p>
                  </>
                ) : offline ? (
                  <>
                    <h3>Queue an assignment</h3>
                    <p className="rd-muted">
                      {offline} Relay can start your assignment automatically once connected.
                    </p>
                    <button className="rd-link" onClick={() => open({ kind: 'settings', tab: 'account' })}>
                      Connection settings <ChevronRight size={13} />
                    </button>
                  </>
                ) : (
                  <>
                    <h3>Ready for an assignment</h3>
                    <p className="rd-muted">
                      Give {w.name} an assignment below, or create a task to specify context and
                      prerequisites.
                    </p>
                  </>
                )}
              </div>
            )}
            {chat.map((c) => {
              const user = c.role === 'user',
                peer = c.role === 'peer'
              const source = panel.source === c.id
              const proposal = c.role === 'agent' ? proposals.get(c.id) : undefined
              const drafting = w.run?.planningMessage === c.id
              const saved = p.notes.find(
                (n) =>
                  (n.source === c.id && n.worker === w.id) ||
                  n.sources?.some((source) => source.worker === w.id && source.source === c.id),
              )
              const m = peer ? byMessage.get(c.id) : undefined
              if (m && m.from === w.id)
                return (
                  <button
                    key={m.id}
                    data-find-row
                    className="rd-outgoing"
                    title={m.text}
                    onClick={() => open({ kind: 'message', id: m.id })}
                  >
                    <Send size={13} />
                    <span>
                      {kinds[m.kind]} to {name(p, m.to)}
                    </span>
                    <span className="rd-ellipsis rd-fill" data-find-text>
                      {m.text}
                    </span>
                    <ChevronRight size={13} />
                  </button>
                )
              if (m)
                return (
                  <button
                    data-find-row
                    className={'rd-row rd-chat-message ' + (source ? 'rd-highlight' : '')}
                    onClick={() => open({ kind: 'message', id: m.id })}
                    key={m.id}
                  >
                    <Avatar skin={byId(p, m.from === w.id ? m.to : m.from)?.skin} size={24} />
                    <span className="rd-fill rd-stack rd-tight">
                      <span className="rd-inline rd-wrap rd-tight">
                        <span className="rd-name">{name(p, m.from)}</span>
                        <ArrowRight size={12} />
                        <span className="rd-name">{name(p, m.to)}</span>
                        <span className="rd-muted">{time(c.at)}</span>
                      </span>
                      <span className="rd-preview" data-find-text>
                        {m.text}
                      </span>
                      <span className="rd-muted">
                        {kinds[m.kind]} · {deliveryLabel(m)}
                        {m.createdByUser ? ' · Sent by you' : ''}
                      </span>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                )
              return (
                <div
                  data-find-row={proposal || !isPlanning(w, c) ? true : undefined}
                  className={'rd-chat ' + (source ? 'rd-highlight' : '')}
                  ref={source ? focus : null}
                  key={c.id}
                >
                  <div className="rd-inline rd-wrap">
                    {!user && <Avatar skin={w.skin} size={22} />}
                    <span className="rd-name">{user ? 'You' : peer ? 'Incoming message' : w.name}</span>
                    <span className="rd-muted rd-fill" title={date(c.at)}>
                      {time(c.at)}
                    </span>
                    {replies.has(c.id) && (
                      <button
                        type="button"
                        className="rd-icon rd-bookmark"
                        title="New task from reply"
                        aria-label="New task from reply"
                        disabled={reference.item === c.id}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => reference.begin(c.id, event.currentTarget)}
                      >
                        <ListPlus size={15} />
                      </button>
                    )}
                    {!w.archived && (
                      <button
                        type="button"
                        className="rd-icon rd-bookmark"
                        title="Quote reply"
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={(event) => quote(event.currentTarget.closest('.rd-chat'), c)}
                      >
                        <Quote size={14} />
                      </button>
                    )}
                    {saved ? (
                      <button className="rd-link" onClick={() => open({ kind: 'brief', id: saved.id })}>
                        <Check size={13} />
                        In brief
                      </button>
                    ) : (
                      <button
                        className="rd-icon rd-bookmark"
                        title="Save to project brief"
                        onClick={() => setSaving(c.id)}
                      >
                        <BookmarkPlus size={15} />
                      </button>
                    )}
                  </div>
                  {reference.item === c.id && reference.picker}
                  {user ? (
                    <div className="rd-chat-user rd-copy" data-find-text>
                      {c.text}
                    </div>
                  ) : proposal?.proposal ? (
                    <div className="rd-box rd-stack rd-tight">
                      <strong data-find-text>{proposal.proposal.goal}</strong>
                      <span className="rd-muted">
                        {proposal.proposal.steps.length === 1
                          ? '1 stage'
                          : proposal.proposal.steps.length + ' stages'}{' '}
                        ·{' '}
                        {proposal.proposal.mission
                          ? 'Launched'
                          : proposal.proposal.declinedAt
                            ? 'Declined'
                            : 'Awaiting review'}
                      </span>
                      <button className="rd-link" onClick={() => open({ kind: 'task', id: proposal.id })}>
                        {proposal.status === 'blocked' ? 'Review proposal' : 'View proposal'}
                        <ChevronRight size={14} />
                      </button>
                      <details>
                        <summary>Original response</summary>
                        <div className="rd-copy">{c.text}</div>
                      </details>
                    </div>
                  ) : drafting ? (
                    <span className="rd-muted">Drafting mission…</span>
                  ) : (
                    <Rich text={c.text} />
                  )}
                  {saving === c.id && (
                    <NoteEditor text={c.text} worker={w.id} source={c.id} exit={() => setSaving('')} />
                  )}
                </div>
              )
            })}
            {preview && (
              <div className="rd-stack rd-tight">
                <button
                  className="rd-row"
                  type="button"
                  onClick={() => open({ kind: 'task', id: preview.id })}
                >
                  <Clock3 size={16} />
                  <span className="rd-fill">
                    <span className="rd-muted">
                      {queued.length > 1 ? 'Next in queue' : 'Assignment queued'}
                    </span>
                    <span className="rd-preview">{preview.title}</span>
                  </span>
                  <ChevronRight size={15} />
                </button>
                {wait && (
                  <div className="rd-inline rd-wrap rd-muted">
                    <span role="status">{wait.hint}</span>
                    {wait.panel && (
                      <button type="button" className="rd-link" onClick={() => open(wait.panel)}>
                        {wait.label}
                        <ChevronRight size={13} />
                      </button>
                    )}
                  </div>
                )}
                {current === preview && <Delegation task={preview} compact />}
              </div>
            )}
            {w.run && (!issue || !blocksWorker(issue)) && (
              <button
                className="rd-link"
                onClick={() => setTab('Activity')}
                style={{ alignSelf: 'flex-start' }}
              >
                <LoaderCircle className="rd-spin" size={14} />
                {transitioning
                  ? waitingOn
                  : tick && ['command', 'file'].includes(tick.kind)
                    ? tick.text
                    : w.name + ' is working…'}
                <ChevronRight size={13} />
              </button>
            )}
          </>
        )}
        {tab === 'Tasks' && (
          <>
            {!w.archived && (
              <button className="rd-btn" onClick={() => open({ kind: 'task', worker: w.id })}>
                <Plus size={15} />
                New task
              </button>
            )}
            {!tasks.length && <p className="rd-muted">No assignments yet.</p>}
            {tasks.filter(active).map((t) => (
              <TaskRow key={t.id} task={t} />
            ))}
            {!!queued.length && (
              <div className="rd-stack">
                <h3 className="rd-title">Queue</h3>
                {queued.map((t, i) => (
                  <QueuedTask key={t.id} task={t} index={i} />
                ))}
              </div>
            )}
            {tasks.some((t) => !active(t) && t.status !== 'queued') && (
              <h3 className="rd-title">Other assignments</h3>
            )}
            {tasks
              .filter((t) => !active(t) && t.status !== 'queued')
              .sort((a, b) => Number(done(a)) - Number(done(b)) || b.at - a.at)
              .map((t) => (
                <TaskRow key={t.id} task={t} />
              ))}
          </>
        )}
        {tab === 'Messages' && (
          <>
            {!w.archived && (
              <button className="rd-btn" onClick={compose}>
                <Send size={14} />
                New message
              </button>
            )}
            {!inbox.length && <p className="rd-muted">Messages and handoffs will appear here.</p>}
            {inbox.map((m) => (
              <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
                <div className="rd-stack rd-tight rd-fill">
                  <span className="rd-inline">
                    {name(p, m.from)} <ArrowRight size={13} /> {name(p, m.to)}
                  </span>
                  <span className="rd-copy">{m.text}</span>
                  <span className="rd-muted">
                    {kinds[m.kind]} · {deliveryLabel(m)} · {date(m.at)}
                  </span>
                </div>
                <ChevronRight size={14} />
              </button>
            ))}
          </>
        )}
        {tab === 'Activity' && <ThreadActivity w={w} />}
      </div>
      {w.archived ? (
        <div className="rd-foot">
          <span className="rd-fill">Archived thread</span>
          <button className="rd-btn" disabled={busy} onClick={() => run('restore', { id: w.id })}>
            Restore
          </button>
        </div>
      ) : (
        <div className="rd-composer">
          {retry && !busy && (
            <div className="rd-muted" role="status">
              Delivery unconfirmed. Retry the original {retryLabel} or edit to send as new.
            </div>
          )}
          {changed && (
            <div className="rd-muted" role="status">
              The turn or send mode changed. Choose how to send this draft.
            </div>
          )}
          {(running || changed || queueNext || !!queued.length) && (
            <div className="rd-inline rd-wrap rd-send-options">
              {!retry && (running || changed || queueNext) && (
                <div className="rd-inline rd-send-mode" role="group" aria-label="Send as">
                  <button
                    aria-pressed={!changed && !queueNext}
                    title={running ? 'Change direction during the current turn' : 'Add an assignment'}
                    onClick={() => {
                      draft.choose(false)
                      composer.current?.focus()
                    }}
                  >
                    <Send size={13} />
                    {running ? 'Steer now' : 'Assign'}
                  </button>
                  <button
                    aria-pressed={!changed && queueNext}
                    title="Start a separate task at the front of this queue"
                    onClick={() => {
                      draft.choose(true)
                      composer.current?.focus()
                    }}
                  >
                    <ListPlus size={15} />
                    Queue next
                  </button>
                </div>
              )}
              {!!queued.length && (
                <button
                  className="rd-link"
                  title={'Next · ' + queued[0].title}
                  onClick={() => setTab('Tasks')}
                >
                  <Clock3 size={13} />
                  {queued.length} queued
                  <ChevronRight size={13} />
                </button>
              )}
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            <textarea
              ref={composer}
              autoFocus={
                panel.focusComposer &&
                foreground !== false &&
                !running &&
                !current &&
                !queued.length &&
                !issue &&
                !chat.length
              }
              aria-label={'Message ' + w.name}
              rows={2}
              placeholder={
                queueNext
                  ? 'Add a separate task at the front of the queue…'
                  : muted
                    ? 'Resolve the inbox item to continue…'
                    : transitioning
                      ? waitingOn
                      : running
                        ? 'Steer ' + w.name + '…'
                        : queued.length
                          ? 'Add another assignment…'
                          : queueHint
                            ? 'Queue an assignment for ' + w.name + '…'
                            : 'Give ' + w.name + ' an assignment…'
              }
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  (!modSend || e.metaKey || e.ctrlKey)
                ) {
                  e.preventDefault()
                  send()
                }
              }}
            />
            <div className="rd-inline rd-tight">
              <button
                type="button"
                className="rd-icon"
                onClick={() => open({ kind: 'task', worker: w.id })}
                title="New task"
              >
                <CirclePlus size={17} />
              </button>
              <button type="button" className="rd-icon" onClick={compose} title="Send to a teammate">
                <Network size={17} />
              </button>
              <span className="rd-fill rd-muted rd-ellipsis">
                {text
                  ? temporary
                    ? 'Draft in memory'
                    : 'Draft saved'
                  : modSend
                    ? '⌘ / Ctrl + Enter'
                    : p.demo
                      ? 'Demo'
                      : 'Codex'}
              </span>
              {running && (
                <button
                  className="rd-btn rd-mini"
                  type="button"
                  disabled={busy || transitioning}
                  onClick={() => run('interrupt', { worker: w.id, expectedTurnId: w.run?.turn ?? null })}
                >
                  <Square size={11} fill="currentColor" />
                  Interrupt
                </button>
              )}
              <button
                type="submit"
                className="rd-primary rd-send"
                title={
                  (retry
                    ? 'Retry ' + retryLabel
                    : queueNext
                      ? 'Queue next'
                      : running
                        ? 'Steer now'
                        : queueHint
                          ? 'Queue assignment'
                          : 'Send') + (modSend ? ' (⌘ / Ctrl + Enter)' : ' (Enter)')
                }
                aria-label="Send"
                aria-description={
                  queueHint && !queueNext && !retry ? 'Queue assignment. ' + queueHint : undefined
                }
                disabled={!text.trim() || busy || unavailable}
              >
                {queueNext || queueHint ? <ListPlus size={18} /> : <ArrowUp size={18} />}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}
