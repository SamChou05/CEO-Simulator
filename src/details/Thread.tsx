import { DesignSlot } from '../design/WorkspaceDesign'
import { outline, threadTopics, useThreadNames } from '../threadOutline'
import { threadKey } from '../attention/signals.mjs'
import { SavedPrompts, type PromptView } from '../SavedPrompts'
import { currentPrompt, expandPrompt, fieldNames, type SavedPrompt } from '../promptCommands'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUp,
  SquareSlash,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  CirclePlus,
  ClipboardList,
  Clock3,
  Crown,
  Ellipsis,
  FilePlus2,
  FileText,
  GitFork,
  GitBranch,
  PanelsTopLeft,
  PanelLeft,
  ArrowUpLeft,
  ListEnd,
  ListPlus,
  ListStart,
  LocateFixed,
  Maximize2,
  MessageSquare,
  Minimize2,
  Network,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Terminal,
} from 'lucide-react'
import { loginChange } from '../work/loginChange.mjs'
import { codexStatus } from '../codexStatus'
import { Avatar } from '../Avatar'
import { turnSettings } from '../TurnSettings'
import { messageLabels } from '../peerLabels'
import { SplitChatMenu } from './SplitChatMenu'
import { ClaudeCode } from './ClaudeCode'
import { unique, uniqueById } from '../records'
import { delegatedWait } from '../attention/delegatedWait.mjs'
import { gateAction, workGate } from '../attention/workGate.mjs'
import { useIncomingLink } from './IncomingContext'
import { threadAccount } from './AccountSelect'
import { Checkout, EffortHold, policyEffort } from './AgentRows'
import { LeadChatHint } from './LeadPolicy'
import { AutomaticModels, useSubagents } from './Subagents'
import { inboxQuestions } from '../inboxQuestions'
import { deliveryLabel, deliveryHolds } from '../messageDelivery'
import { turnActivity } from '../office/TurnActivity'
import './thread-activity.css'
import { markRepliesRead } from '../office/unread'
import { useComposerExtras } from './ComposerExtras'
import { useChatDraft, useLocalText } from '../localDrafts'
import { receiptMatches } from './receiptThread'
import { replyIndex } from './replyIndex'
import { ForkHistory, hasForkSource, replyForkPanel, useForkOrigin } from './ReplyFork'
import { blocksWorker, priorityIssue, currentTask, destination, by as byId } from '../model'
import type { Worker, Task, Panel, Log, Project } from '../types'
import type { UsageSnapshot } from '../usage/Usage'
import { ProjectName } from '../ProjectName'
import { usePanel, useProjectTag } from './context'
import { Head } from './Panel'
import { ChatRow, type ChatActions } from './ChatRow'
import { WorkerGoal, type OpenGoal } from './WorkerGoal'
import { peerMode, useThreadCommands } from './ThreadCommands'
import { useThreadPaths } from './ThreadPaths'
import { threadTarget } from '../files/threadTask'
import { replyCheckout, replyPath } from '../files/replyPath'
import './ThreadFiles.css'
import './thread-composer.css'
import { chatClock, date, time, kinds } from './format'
import { active, done, TaskRow, Delegation } from './TaskRows'
import { Queue } from './Queue'
import { NoteEditor } from './NoteEditor'
import { chatPageSize, useChatWindow } from './useChatWindow'
import { useOpenReceipt } from './ThreadMessages'
import { TeamReports, delegatedGoals } from './TeamReports'
import { ThreadMailbox } from './ThreadMailbox'
import { useThreadFind } from './ThreadFind'
import { useReplyReference } from './ReplyReference'
import { replyAddress } from '../../server/reply-address.mjs'
import { connectionRoster } from './connectCommand'

type Turn = ReturnType<typeof turnActivity>
function chatStatus(signal: Turn, worker: Worker) {
  const [first, second] = signal.groups
  if (signal.groups.length > 2) {
    const more = signal.total - first.count - second.count
    return `Open now · ${first.label}, ${second.label} +${more}`
  }
  return (
    signal.summary ||
    (signal.phase === 'Assignment turn active' ? worker.name + ' is working…' : signal.phase)
  )
}

function ThreadActivity({ w, signal, source }: { w: Worker; signal?: Turn; source?: string }) {
  const { p, open, foreground } = usePanel()
  const Current = signal?.groups[0]?.Icon ?? Activity
  const events = p.events.filter((e) => e.worker === w.id)
  const focus = useRef<HTMLDivElement>(null)
  const selected = source && events.find((e) => e.id === source || e.ref === source)
  useLayoutEffect(() => {
    focus.current?.scrollIntoView({ block: 'center' })
  }, [source])
  function target(e: Log): Panel | undefined {
    if (e.kind === 'lookup') return destination(p, e)
    if (!e.ref) return
    if (p.messages.some((m) => m.id === e.ref)) return { kind: 'message', id: e.ref }
    if (p.tasks.some((t) => t.id === e.ref)) return { kind: 'task', id: e.ref }
    if (p.issues.some((i) => i.id === e.ref)) return { kind: 'issue', id: e.ref }
    if (p.notes.some((n) => n.id === e.ref)) return { kind: 'brief', id: e.ref }
    if (w.chat.some((c) => c.id === e.ref)) return { kind: 'thread', id: w.id, source: e.ref }
  }
  return (
    <div className="rd-stack">
      {signal && (
        <div className="rd-inline rd-turn-state" role={foreground === false ? undefined : 'status'}>
          <Current size={16} aria-hidden="true" />
          <div className="rd-fill">
            <strong>{signal.phase}</strong>
            {signal.summary && <div>{signal.summary}</div>}
          </div>
        </div>
      )}
      {events.length ? (
        <h3 className="rd-title">{p.demo ? 'Simulated events' : 'Recorded events'}</h3>
      ) : (
        <span className="rd-muted">
          {signal ? 'No recorded events yet.' : 'Activity will appear here as this thread works.'}
        </span>
      )}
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
                  {link.lookupEvent ? 'View receipt' : 'Open'}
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

function usageWait(p: Project & { usage?: UsageSnapshot }, worker: string, task?: string) {
  return p.usage?.waits?.find((row) => row.worker === worker && (!task || row.task === task))
}

// Only explain the front of the queue. Don't promise that connecting will
// start work while a more specific hold still needs attention.
function queueWait(p: Project, task: Task, hint?: string, shown?: string) {
  const gate = workGate(p, task)
  if (gate && gate.issue.id === shown) return
  if (gate) return gateAction(p, gate)
  const shared = delegatedWait(p, task)
  if (shared) return { hint: shared.text, label: 'Open blocking task', panel: shared.panel }
  if (task.waitReason) return { hint: task.waitReason }
  const hold = usageWait(p, task.worker, task.id)
  if (hold) return { hint: hold.reason, label: 'Usage & limits', panel: { kind: 'usage' } }
  if (p.paused) return { hint: 'The project queue is paused.' }
  if (byId(p, task.worker)?.queuePaused) return
  if (hint) return { label: 'Connection settings', panel: { kind: 'settings', tab: 'account' }, hint }
}

const atBottom = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 48

export function Thread({ w }: { w: Worker }) {
  const scope = usePanel()
  const { p, panel, open, run, busy, foreground, snapshot } = scope
  const tag = useProjectTag()
  const peers = useMemo(() => messageLabels(p), [p])
  const clock = useMemo(chatClock, [])
  const displayName = peers.name(w.id)
  const titles = useThreadNames()
  const topics = useMemo(() => threadTopics(p, titles.saved), [p, titles.saved])
  const topic = topics.get(w.id)
  const family = useMemo(() => outline(p.workers.filter((row) => !row.archived)), [p.workers])
  const parent = family.parents.get(w)
  const children = family.children.get(w) ?? []
  const [rename, editTitle] = useState<string>()
  const [details, setDetails] = useState(false)
  const view = scope.splitPane ? undefined : scope.chatView
  const related = !!parent || !!children.length || !!view?.main
  const branch = () => {
    setMenu(false)
    open({ kind: 'worker', parentThread: w.id })
  }
  const visit = (worker: Worker) =>
    view ? view.navigate(worker.id) : open({ kind: 'thread', id: worker.id })
  const account = threadAccount(scope, w)
  const turn = turnSettings(w, account.next)
  const sprite = !p.demo && !p.activityStale && (turn.active ? turn.current : turn.next)
  const { textOnly, mismatch } = account
  const codex = !textOnly && !mismatch
  const changedLogin = !p.demo && account.profile?.accountChanged === true
  const blocked = mismatch || (textOnly && !!account.problem)
  const goals = useMemo(() => delegatedGoals(p.tasks, w.id), [p.tasks, w.id])
  const tabs = ['Chat', 'Tasks', 'Team', 'Messages', 'Activity']
  const [tab, setTab] = useState(tabs.find((v) => v.toLowerCase() === panel.tab?.toLowerCase()) || 'Chat')
  // Keep a removed assignment visible as unavailable until the user leaves Team.
  const visibleTabs = goals.length || tab === 'Team' ? tabs : tabs.filter((name) => name !== 'Team')
  const modSend = useLocalText('relay:send').text === 'mod'
  const [menu, setMenu] = useState(false)
  const [saving, setSaving] = useState('')
  const [confirmArchive, setConfirmArchive] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const chatTab = useRef<HTMLButtonElement>(null)
  const activityTab = useRef<HTMLButtonElement>(null)
  // Jumping to current work must not reopen a previous log's details.
  const [skippedEvent, setSkippedEvent] = useState<string>()
  const fromReceipt = 'peerOrigin' in panel
  const activitySource = fromReceipt || panel.source === skippedEvent ? undefined : panel.source
  const focus = useRef<HTMLElement>(null)
  const revealedOrigin = useRef<HTMLElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const pinned = useRef(!panel.source)
  const [following, setFollowing] = useState(!panel.source)
  const find = useThreadFind(tab, area, composer, pinned)
  const openReceipt = useOpenReceipt()
  const [receipt, setReceipt] = useState<{ id: string; open: boolean }>()
  function inspectReceipt(button: HTMLButtonElement, id: string) {
    if (!find.active && (pinned.current || receipt?.id === id)) setReceipt({ id, open: true })
    openReceipt(button, id)
  }
  const tasks = useMemo(() => p.tasks.filter((t) => t.worker === w.id), [p.tasks, w.id])
  const queued = tasks.filter((t) => t.status === 'queued')
  const issue = priorityIssue(p.issues.filter((i) => i.worker === w.id))
  const current = currentTask(p, w)
  const messages = useMemo(() => uniqueById(p.messages), [p.messages])
  const teammate = messages.find(
    (m) => m.from === w.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  // Demo assignments have no provider turn. Keep each tied to its own task.
  const activeRun =
    w.run ?? (p.demo && current && active(current) ? { key: 'demo:' + current.id } : undefined)
  const running = !!activeRun
  const offline =
    !running && !p.demo && snapshot && codex
      ? !account.profile
        ? 'Waiting for this agent’s Codex account to be restored.'
        : codexStatus(snapshot.accounts ? account.profile : snapshot).queue
      : undefined
  const paused = w.queuePaused || p.paused
  const effortHold = policyEffort(p, w)?.hold
  const draft = useChatDraft(p.id, w.id, activeRun, p.demo)
  const { text, setText, temporary, position, retry, changed, missingRun } = draft
  const helpers = useSubagents(
    codex && w.lead && !retry && (!running || position) ? w.id : undefined,
    false,
    Math.max(0, (p.workerLimit ?? 0) - p.workers.filter((agent) => !agent.archived).length),
  )
  const queueHint =
    (!running || position) && paused
      ? w.queuePaused
        ? 'Agent queue paused.'
        : 'Project queue paused.'
      : (offline ?? (!running || position ? effortHold : undefined))
  const goal = useRef<OpenGoal>(null)
  // Preserve local command handling even when the shortcut button is hidden.
  // An unsupported command must never fall through as a text assignment.
  const unsupported = (name?: string) =>
    (!codex && (name === 'message' || name === 'profile' || !!peerMode(name))) ||
    (blocked && (name === 'task' || name === 'template'))
  const [prompts, setPrompts] = useState<{ view: PromptView; key?: string; text: string; replace: boolean }>()
  function showPrompts(view: PromptView, replace = false) {
    setMenu(false)
    setPrompts({ view, key: draft.intentKey, text, replace })
  }
  function putPrompt(value: string) {
    if (busy || foreground === false || w.archived || !draft.insertPrompt(value)) return false
    commands.edited()
    quotedText.current = value
    return true
  }
  function expand(row: SavedPrompt, argument: string) {
    if (busy || foreground === false) return
    if (!currentPrompt(row))
      return showPrompts(
        { kind: 'library', warning: 'That command changed. Choose a saved prompt again.' },
        true,
      )
    if (row.fields && fieldNames(row.body).length) showPrompts({ kind: 'fill', prompt: row, argument }, true)
    else putPrompt(expandPrompt(row, new Map(), argument))
  }
  const commands = useThreadCommands(
    draft.literal ? '' : text,
    draft.intentKey,
    !retry && !w.archived,
    { sender: w.id, choices: peers.choices, p, snapshot },
    expand,
    (name, argument, targetId, ruleAddress) => {
      if (busy || foreground === false || unsupported(name)) return
      if (name === 'prompts') return showPrompts({ kind: 'library' }, true)
      draft.localCommand(() => {
        const mode = peerMode(name)
        if (mode) {
          if (targetId) {
            open({
              kind: 'message',
              worker: w.id,
              source: targetId,
              tab: mode,
              messageDraft: { text: argument ?? '', command: text, key: draft.intentKey, ruleAddress },
            })
          } else {
            const prefix = '/' + name + ' '
            commands.edited(prefix)
            setText(prefix)
            composer.current?.focus()
          }
          // Keep the command on cancel. Only an accepted send or rule save clears it.
          return false
        }
        if (name === 'template') {
          if (targetId && argument) {
            open({ kind: 'task', worker: w.id, taskTemplate: { id: targetId, name: argument } })
            return true
          }
          editMessage('/template ')
          composer.current?.focus()
          return false
        }
        if (name === 'ui') {
          open({ kind: 'settings', tab: 'workspace', layoutPrompt: { text: argument ?? '' } })
          return true
        }
        if (name === 'goal') {
          if (view?.main) setDetails(true)
          return goal.current?.(argument) ?? false
        }
        if (name === 'task' || name === 'message') open({ kind: name, worker: w.id })
        else if (name === 'profile') open({ kind: 'worker', id: w.id })
        else if (name === 'queue' || name === 'activity') setTab(name === 'queue' ? 'Tasks' : 'Activity')
        else open({ kind: name })
        return true
      })
    },
  )
  function editMessage(value: string) {
    commands.edited(value)
    setText(value)
  }
  const paths = useThreadPaths(
    w,
    draft,
    composer,
    codex && !busy && !commands.active && !find.active && tab === 'Chat',
    editMessage,
  )
  const composerId = useId()
  const pickerOpen = commands.active || !!paths.list
  const followEnd = useRef(false)
  const [composerExpanded, setComposerExpanded] = useState(false)
  function resizeComposer() {
    const input = composer.current
    if (!input || foreground === false || input.closest('[inert]')) return
    followEnd.current = input.selectionStart === input.value.length && atBottom(input)
    input.focus({ preventScroll: true })
    setComposerExpanded(!composerExpanded)
  }
  useLayoutEffect(() => {
    const input = composer.current
    const pane = input?.closest('[data-split-chat]') ?? input?.closest('.rd-drawer')
    const card = input?.closest('.rd-composer')
    if (!input || !pane || !card || foreground === false) return
    // Shrinking a textarea doesn't scroll the last line back into view.
    if (followEnd.current && document.activeElement === input) input.scrollTop = input.scrollHeight
    followEnd.current = false
    if (!composerExpanded && !pickerOpen) return
    // A picker, a warning or a shorter viewport can move the send controls
    // below a small pane. Only scroll the chat being edited.
    if (pickerOpen && document.activeElement === input)
      card.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    const fit = new ResizeObserver(() => {
      if (document.activeElement === input && pane.scrollHeight > pane.clientHeight)
        pane.scrollTop = pane.scrollHeight
    })
    fit.observe(pane)
    fit.observe(card)
    return () => fit.disconnect()
  }, [composerExpanded, foreground, pickerOpen])
  const retryLabel = retry === 'steer' ? 'steering message' : position ? 'queued task' : 'assignment'
  const hold = useMemo(() => deliveryHolds(p), [p])
  const escalations = useMemo(() => inboxQuestions(p), [p])
  // When Exchange owns a receipt it needn't appear in three places.
  // A chat search still covers all messages, as does the Messages tab.
  const sharedReceipts = find.active ? undefined : scope.splitReceipts
  const { inbox, byMessage, chat, proposals, isPlanning, replies } = useMemo(() => {
    const inbox = messages.filter((m) => m.to === w.id || m.from === w.id)
    const byMessage = new Map(inbox.map((m) => [m.id, m]))
    const index = replyIndex(p, w, tasks)
    // Confirmed incoming messages can already have a persistent peer row.
    // Match the same unique receipt used by the chat renderer in both cases.
    const transcript = sharedReceipts
      ? w.chat.filter((row) => {
          const message = row.role === 'peer' && byMessage.get(row.id)
          return !message || !sharedReceipts.has(message)
        })
      : w.chat
    const chat = [
      ...transcript,
      ...inbox
        .filter(
          (m) =>
            !sharedReceipts?.has(m) && !index.chatIds.has(m.id) && (m.from === w.id || m.state !== 'sent'),
        )
        .map((m) => ({
          id: m.id,
          role: 'peer',
          text: m.text,
          at: m.from === w.id ? m.at : m.receivedAt || m.at,
        })),
    ].sort((a, b) => a.at - b.at)
    return { ...index, inbox, byMessage, chat }
  }, [p, w, tasks, messages, sharedReceipts])
  const canFork = codex && !running && hasForkSource(p, w)
  const { sourceItem: requested, warning } = useForkOrigin(w, replies)
  const sourceItem = useMemo(() => {
    if (!requested || !receiptMatches(panel, p, w, byMessage.get(requested))) return
    return unique(chat, requested)
  }, [chat, requested, panel, p, w, byMessage])
  // Back needs the original button even when a burst rolls the tail forward.
  // Reuse the deep-link window so the intervening history can stay unmounted.
  const retained = useMemo(() => {
    if (fromReceipt && receipt?.id === requested && !sourceItem) return
    const row = unique(chat, receipt?.id)
    if (row?.role === 'peer' && byMessage.has(row.id) && chat.indexOf(row) < chat.length - chatPageSize)
      return row
  }, [chat, byMessage, receipt?.id, fromReceipt, requested, sourceItem])
  const shareSender = useMemo(() => {
    if (!codex || !replies.size) return
    const roster = connectionRoster(p, snapshot)
    if (roster.get(w.id)?.worker !== w || roster.size < 2) return
    return replyAddress(p, w)
  }, [p, snapshot, w, codex, replies])
  const reference = useReplyReference(w.id, replies, tab === 'Chat', shareSender)
  const history = useChatWindow(
    chat,
    find.active && tab === 'Chat',
    following || (foreground === false && !!receipt?.open),
    retained ?? sourceItem,
    saving,
    reference.item,
  )
  // Only the reported turn describes current work. The newest event may
  // belong to a previous turn and can contain private command text.
  const signal = w.run && !p.demo && !w.archived ? turnActivity(p, w) : undefined
  const Current = signal?.groups[0]?.Icon ?? Activity
  const activityText =
    signal && (!issue || !blocksWorker(issue) || (issue.task && issue.task !== w.run?.task))
      ? chatStatus(signal, w)
      : undefined
  const compact = signal && signal.groups.length > 2
  const activityHint = compact ? 'Open thread activity · ' + signal.summary : 'Open thread activity'
  // The policy blocks dispatch, but the composer can still add a task.
  const muted = !running && !!issue && issue.kind !== 'effort' && blocksWorker(issue)
  const front = !running && !w.archived && !(current && active(current)) ? queued[0] : undefined
  const wait =
    front && !muted && teammate?.task !== front.id ? queueWait(p, front, offline, issue?.id) : undefined
  // Keep the task clickable even on short screens, where the pinned
  // assignment strip is hidden to preserve space for the conversation.
  const preview = !chat.length || wait ? front : undefined
  const transitioning = !!w.run && (!w.run.turn || w.run.checking || w.run.finishing || !!w.run.stop)
  // An active text turn cannot be steered. Require an explicit queue
  // choice rather than turning a steering draft into a new assignment.
  const chooseQueue = textOnly && running && !position && !retry
  const unavailable =
    blocked ||
    chooseQueue ||
    (textOnly && retry === 'steer') ||
    changed ||
    (!retry && !position && (muted || transitioning || missingRun))
  const last = chat.at(-1)
  const extras = useComposerExtras(
    draft,
    busy || foreground === false,
    tab === 'Chat' &&
      following &&
      !find.active &&
      !issue &&
      !running &&
      !current &&
      !position &&
      !unavailable &&
      !p.activityStale &&
      !p.storageHold &&
      !changedLogin &&
      last &&
      last.role === 'agent' &&
      replies.get(last.id) === last.text
      ? last
      : undefined,
    () => composer.current?.focus(),
    editMessage,
    () => showPrompts({ kind: 'edit', body: text }),
  )
  const canAppend = running || muted || !!queued.length || position === 'last'
  const showModes = !blocked && !retry && (canAppend || changed || !!position)
  // An idle assignment goes to the back by default. Only an explicit
  // queue choice survives a change of turn without a fresh confirmation.
  const order = position || (!running && !muted && queued.length ? 'last' : undefined)
  const queueLabel = order === 'next' ? 'Queue next' : order === 'last' ? 'Queue last' : undefined
  const sendLabel = retry
    ? 'Retry ' + retryLabel
    : blocked
      ? 'Check the assigned account'
      : chooseQueue
        ? 'Choose a queue position'
        : (queueLabel ?? (running ? 'Steer now' : queueHint ? 'Queue assignment' : 'Send'))
  const waitingOn = w.run?.stop
    ? 'Stopping…'
    : w.run?.checking
      ? 'Checking code…'
      : w.run?.finishing
        ? 'Recording results…'
        : 'Connecting…'
  const incoming = useIncomingLink(w, running && !changed && !position ? 'steer' : 'thread')
  useLayoutEffect(() => {
    if ((tab === 'Messages' || tab === 'Team') && area.current) area.current.scrollTop = 0
  }, [tab])
  useLayoutEffect(() => {
    if (tab === 'Activity' && area.current && !activitySource) area.current.scrollTop = 0
    if (tab !== 'Chat') return
    // Verification may finish behind another panel. Reveal the row once
    // it is visible, then preserve any manual scroll on subsequent Back.
    if (panel.forkOrigin || sourceItem) {
      if (!sourceItem || foreground === false || revealedOrigin.current === focus.current) return
      if (fromReceipt && !revealedOrigin.current) focus.current?.focus({ preventScroll: true })
      revealedOrigin.current = focus.current
    }
    if (sourceItem && focus.current) {
      const oversized =
        panel.forkOrigin && area.current && focus.current.offsetHeight > area.current.clientHeight
      focus.current.scrollIntoView({ block: oversized ? 'start' : 'center' })
      pinned.current = false
    } else if (area.current) {
      if (fromReceipt && revealedOrigin.current === document.activeElement)
        chatTab.current?.focus({ preventScroll: true })
      const overflow = area.current.scrollHeight - area.current.clientHeight
      pinned.current = overflow <= 0 || overflow > 95 || !!w.run
      area.current.scrollTop = pinned.current ? overflow : 0
    }
  }, [tab, sourceItem?.id, sourceItem && foreground])
  useLayoutEffect(() => {
    const el = area.current
    if (foreground === false || find.active || tab !== 'Chat' || !el || !pinned.current) return
    if (receipt?.open || (chat.length > chatPageSize && el.contains(document.activeElement)))
      pinned.current = atBottom(el)
    else el.scrollTop = el.scrollHeight
  }, [
    last?.text,
    chat.length,
    tab,
    foreground,
    preview?.id,
    wait?.hint,
    !!incoming,
    activityText,
    composerExpanded,
    // Keep the latest reply visible when the draft controls resize the editor.
    !!extras.controls,
    extras.visible,
    extras.suggestion,
    draft.parked.length,
  ])
  useEffect(() => {
    if (!receipt || foreground === false || find.active) return
    // On Back the receipt still owns keyboard focus. Drop its extra page
    // once the reader follows the tail again and focus has left history.
    if (!retained || tab !== 'Chat' || (following && !area.current?.contains(document.activeElement)))
      setReceipt(undefined)
    else if (receipt.open) setReceipt({ ...receipt, open: false })
  }, [receipt, retained, foreground, following, find.active, tab])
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
      atBottom(el)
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
  function choose(order?: 'next' | 'last') {
    draft.choose(order)
    composer.current?.focus()
  }
  function queueNotice() {
    if (blocked || retry || changed || (!muted && !position)) return
    if (p.paused && !w.queuePaused) return 'Project queue paused. New tasks wait.'
    if (muted && issue?.kind !== 'budget')
      return position ? 'Queued work waits for the inbox item.' : 'Choose where to queue a separate task.'
    if (running || paused || effortHold) return
    // Budget alerts can cover multiple agents but only one task lineage.
    const hold = usageWait(p, w.id)
    if (issue?.kind === 'budget' || (hold && hold.kind !== 'capacity'))
      return hold?.message
        ? 'Queue order applies to tasks. The pending message still has its own limit.'
        : 'Queue next may start immediately on its own budget. Queue last follows earlier ready tasks.'
    if (!queued.length && !offline) return 'Nothing else queued. This task may start immediately.'
  }
  const notice = unsupported(commands.selected)
    ? 'This command is unavailable for this agent.'
    : queueNotice()
  function composerHint() {
    if (blocked) return 'Draft only · Check the assigned account…'
    if (position === 'next') return 'Add a separate task at the front of the queue…'
    if (position === 'last') return 'Add a separate task at the end of the queue…'
    if (muted) return 'Choose Queue next or Queue last…'
    if (transitioning) return waitingOn
    if (chooseQueue) return 'Choose Queue next or Queue last…'
    if (running) return 'Steer ' + w.name + '…'
    if (queued.length) return 'Add another assignment…'
    if (queueHint) return 'Queue an assignment for ' + w.name + '…'
    return 'Give ' + w.name + ' an assignment…'
  }
  function prepareFileTask() {
    if (busy || foreground === false || commands.active) return
    const copy = draft.copyForTask()
    const target = threadTarget(p, w.id)
    if (copy && target) open({ kind: 'files', worker: w.id, threadTask: { ...copy, target } })
  }
  const send = () => {
    if (commands.active) return commands.select()
    if (busy || !text.trim() || unavailable) return
    const intent = draft.submit(helpers.keys)
    if (!intent) return
    const { key, mode, turn } = intent
    const data =
      mode === 'steer'
        ? { key, worker: w.id, text, expectedTurnId: turn }
        : {
            key,
            worker: w.id,
            title: text,
            ...(mode === 'queue' && { next: true }),
            ...(intent.subagentKeys && { subagentKeys: intent.subagentKeys }),
          }
    run(mode === 'steer' ? 'chat' : 'task', data, () => {
      // The user can leave a docked composer while the request is in
      // flight. The receipt must not intercept their next keystroke.
      const focused = document.activeElement
      if (focused && focused !== document.body && !composer.current?.form?.contains(focused)) return
      find.dismiss()
      pinned.current = true
      if (!position) {
        setTab('Chat')
        if (area.current) area.current.scrollTop = area.current.scrollHeight
      }
      composer.current?.focus()
    })
  }
  // Place the caret with the quoted draft. A later frame can overwrite a
  // selection or reclaim focus after the user has moved on.
  const quotedText = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    const quoted = quotedText.current
    quotedText.current = undefined
    const input = composer.current
    if (!input || quoted !== text || foreground === false) return
    input.focus()
    input.setSelectionRange(input.value.length, input.value.length)
    input.scrollTop = input.scrollHeight
  }, [text, foreground])
  function selectedText(bubble: Element | null) {
    const selection = window.getSelection()
    const selected =
      selection &&
      !selection.isCollapsed &&
      bubble?.contains(selection.anchorNode) &&
      bubble.contains(selection.focusNode)
        ? selection.toString().trim()
        : ''
    return selected
  }
  const quote: ChatActions['quote'] = (bubble, message) => {
    const selected = selectedText(bubble)
    const source = message.role === 'user' ? 'You' : w.name
    const snippet = (selected || message.text).replace(/^/gm, '> ')
    const next = (text ? text.trimEnd() + '\n\n' : '') + '> ' + source + ' wrote\n' + snippet + '\n\n'
    quotedText.current = next
    setText(next)
  }
  // A memoized row's clicks must see the latest committed composer,
  // reply index, navigation and fork binding.
  const checkout = codex ? replyCheckout(p, w.id) : undefined
  const handlers: ChatActions = {
    file(id, target, address) {
      if (!checkout || checkout.target !== target || !replies.has(id) || foreground === false) return
      const ref = replyPath(address, checkout.root)
      if (ref) open({ kind: 'files', worker: w.id, file: ref.path, replyPath: { target, address } })
    },
    open,
    save: setSaving,
    prompt(id, bubble) {
      const row = unique(w.chat, id)
      if (!row || w.archived || foreground === false) return
      const excerpt = selectedText(bubble) || row.text
      if (row.role === 'user') showPrompts({ kind: 'edit', body: excerpt })
      else if (replies.has(id)) showPrompts({ kind: 'annotate', quote: excerpt, author: displayName })
    },
    quote,
    begin: reference.begin,
    fork(id) {
      if (!canFork || busy || !replies.has(id)) return
      const c = unique(w.chat, id)
      if (c) open(replyForkPanel(p, w, c))
    },
  }
  const actions = useRef(handlers)
  useLayoutEffect(() => {
    actions.current = handlers
  })
  const compose = () => open({ kind: 'message', worker: w.id })
  function changeQueue(paused: boolean) {
    setMenu(false)
    run('pauseWorker', { worker: w.id, paused, expectedRevision: w.queueRevision ?? 0 })
  }
  return (
    <>
      <Head
        icon={<Avatar size={39} action={signal?.action} {...sprite} />}
        title={
          <span className="rd-inline">
            {/* Let a shared name wrap so its distinguishing suffix stays visible. */}
            {topic ? (
              <span className="rd-ellipsis" title={topic}>
                {topic}
              </span>
            ) : displayName === w.name ? (
              <span className="rd-ellipsis">{w.name}</span>
            ) : (
              <bdi>{displayName}</bdi>
            )}
            {w.lead && <Crown size={15} color="#d19415" />}
          </span>
        }
        detail={
          topic ? (
            <>
              {displayName} · {tag ? <ProjectName name={p.name} tag={tag} /> : p.name} · {w.role}
            </>
          ) : p.demo ? (
            'Demo · Simulated agent · ' + w.role
          ) : tag ? (
            <>
              <ProjectName name={p.name} tag={tag} /> · {w.role}
            </>
          ) : (
            p.name + ' · ' + w.role
          )
        }
        actions={
          <div className="rd-menu rd-inline" ref={popover}>
            {view?.sidebar && (
              <button className="rd-icon" title="Show sidebar" onClick={view.sidebar}>
                <PanelLeft size={16} />
              </button>
            )}
            {view && (
              <button
                className="rd-icon thread-toggle"
                title={view.main ? 'Workspace view' : 'Maximize chat'}
                aria-label={view.main ? 'Workspace view' : 'Maximize chat'}
                onClick={view.toggle}
              >
                {view.main ? (
                  <>
                    <PanelsTopLeft size={16} />
                    <span>Workspace</span>
                  </>
                ) : (
                  <Maximize2 size={16} />
                )}
              </button>
            )}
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
              <div className="rd-popup" style={{ maxHeight: 'calc(100dvh - 110px)', overflowY: 'auto' }}>
                {!w.archived && (
                  <>
                    <button onClick={() => open({ kind: 'desk', id: w.id })}>
                      <LocateFixed size={15} />
                      Show in Office
                    </button>
                    {!related && (
                      <button onClick={branch}>
                        <GitBranch size={15} />
                        New subthread
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setMenu(false)
                        editTitle(titles.saved[threadKey(p, w.id)] ?? topic ?? '')
                      }}
                    >
                      <Pencil size={15} />
                      Rename thread
                    </button>
                    <button onClick={() => showPrompts({ kind: 'library' })}>
                      <SquareSlash size={15} />
                      Saved prompts
                    </button>
                    <SplitChatMenu w={w} label={peers.name} dismiss={() => setMenu(false)} />
                    {codex && (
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
                      </>
                    )}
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
                    {codex && !p.demo && (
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
                    {codex && w.codex && (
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
                    {codex && (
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
                    )}
                  </>
                )}
                {codex && w.archived && (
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
      {rename !== undefined && (
        <form
          className="rd-thread-title"
          onSubmit={(e) => {
            e.preventDefault()
            titles.rename(p, w, rename)
            editTitle(undefined)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              editTitle(undefined)
            }
          }}
        >
          <input
            aria-label="Thread title"
            placeholder="Automatic title"
            maxLength={100}
            autoFocus
            value={rename}
            onChange={(e) => editTitle(e.target.value)}
          />
          <button className="rd-btn rd-mini" type="submit">
            Save title
          </button>
          <button
            className="rd-link"
            type="button"
            onClick={() => {
              titles.rename(p, w, '')
              editTitle(undefined)
            }}
          >
            Use automatic title
          </button>
          <button className="rd-link" type="button" onClick={() => editTitle(undefined)}>
            Cancel
          </button>
        </form>
      )}
      {titles.temporary && (
        <div className="rd-muted" role="status">
          Thread titles are only saved in memory.
        </div>
      )}
      {related && (
        <div
          className="thread-relations"
          role="group"
          aria-label="Related threads"
          data-compact={(view?.main && tab === 'Chat' && !details) || undefined}
        >
          {view?.main && tab === 'Chat' && (
            <button
              aria-expanded={details}
              onClick={() => setDetails(!details)}
              title="Checkout, goal and thread tabs"
            >
              {details ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Details
            </button>
          )}
          {(parent || children.length > 0) && (
            <div className="thread-links">
              {parent && (
                <button onClick={() => visit(parent)} title={'Parent thread · ' + parent.name}>
                  <ArrowUpLeft size={14} />
                  <span>{topics.get(parent.id) || parent.name}</span>
                </button>
              )}
              {children.map((child) => (
                <button key={child.id} title={'Subthread · ' + child.name} onClick={() => visit(child)}>
                  <GitBranch size={13} />
                  <span>{topics.get(child.id) || child.name}</span>
                </button>
              ))}
            </div>
          )}
          {!w.archived && (
            <button className="new-branch" onClick={branch} title="New subthread" aria-label="New subthread">
              <Plus size={14} />
              <span>New subthread</span>
            </button>
          )}
        </div>
      )}
      <Checkout worker={w} withModel />
      {changedLogin && (
        <div className="rd-strip rd-warn" role="status">
          {loginChange.help}
        </div>
      )}
      {effortHold && <EffortHold reason={effortHold} />}
      {w.forkPoint && <ForkHistory worker={w} point={w.forkPoint} />}
      {warning && (
        <div className="rd-strip rd-muted" role="status">
          {warning}
        </div>
      )}
      <WorkerGoal worker={w} opener={goal} />
      <div className="rd-tabs rd-thread-tabs">
        {visibleTabs.map((item) => (
          <button
            key={item}
            ref={item === 'Activity' ? activityTab : item === 'Chat' ? chatTab : undefined}
            aria-pressed={tab === item}
            onClick={() => setTab(item)}
          >
            {item}
          </button>
        ))}
      </div>
      <DesignSlot location="chat" project={p} />
      {find.bar(history.pending, history.reveal)}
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
      {codex && confirmArchive && (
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
      {issue && issue.kind !== 'effort' && (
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
        className={history.expanded ? 'rd-body rd-find-expanded' : 'rd-body'}
        ref={area}
        onFocus={() => {
          if (tab === 'Chat') setFollowing(false)
        }}
        onBlur={(e) => {
          if (history.pageFocus) history.pageFocus.current = null
          if (tab === 'Chat' && !e.currentTarget.contains(e.relatedTarget)) setFollowing(pinned.current)
        }}
        onScroll={(e) => {
          if (tab !== 'Chat' || foreground === false || find.active) return
          const el = e.currentTarget
          pinned.current = atBottom(el)
          // Scrolling back to the tail ends the temporary paging focus.
          // Leave deliberate focus on controls and editors alone.
          const row = history.pageFocus?.current
          if (
            pinned.current &&
            row &&
            row === document.activeElement &&
            row.getBoundingClientRect().bottom <= el.getBoundingClientRect().top
          )
            chatTab.current?.focus({ preventScroll: true })
          setFollowing(pinned.current && !el.contains(document.activeElement))
          if (pinned.current) markVisibleReplies()
        }}
      >
        {tab === 'Chat' && (
          <>
            {teammate && (
              <button
                key={teammate.id}
                className="rd-row"
                onClick={(event) => openReceipt(event.currentTarget, teammate.id)}
              >
                <CircleHelp size={15} />
                <span className="rd-fill">
                  Waiting on {peers.name(teammate.to)} · {teammate.text}
                </span>
                <ChevronRight size={14} />
              </button>
            )}
            {!chat.length && !running && !current && !queued.length && !issue && !teammate && !w.archived && (
              <div className="rd-empty">
                <Avatar size={52} action={signal?.action} {...sprite} />
                {mismatch ? (
                  <h3>Relay can’t verify this thread’s account.</h3>
                ) : textOnly ? (
                  <>
                    <h3>
                      {blocked ? 'Text assignments unavailable' : 'Text assignments and code proposals'}
                    </h3>
                    <p className="rd-muted">
                      Relay checks this conversation when you send. A restart or disconnect requires a new
                      agent.
                    </p>
                  </>
                ) : paused ? (
                  <>
                    <h3>Queue an assignment</h3>
                    <p className="rd-muted">You can add tasks now. They’ll wait until the queue resumes.</p>
                  </>
                ) : offline ? (
                  <>
                    <h3>Queue an assignment</h3>
                    <p className="rd-muted">
                      {offline}{' '}
                      {!effortHold && 'Relay can start your assignment automatically once connected.'}
                    </p>
                    <button className="rd-link" onClick={() => open({ kind: 'settings', tab: 'account' })}>
                      Connection settings <ChevronRight size={13} />
                    </button>
                  </>
                ) : effortHold ? (
                  <h3>Queue an assignment</h3>
                ) : (
                  <>
                    <h3>Ready for an assignment</h3>
                    <p className="rd-muted">
                      Give {w.name} an assignment below, or create a task to specify context and
                      prerequisites.
                    </p>
                  </>
                )}
                <LeadChatHint worker={w} />
              </div>
            )}
            {history.before}
            {history.rows.map((c, i) => {
              if (!c) return history.gap?.(i)
              const hidden = history.reveal?.hidden.has(c.id)
              const user = c.role === 'user',
                peer = c.role === 'peer'
              const source = sourceItem === c
              const link = source
                ? (el: HTMLElement | null) => {
                    focus.current = el
                  }
                : undefined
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
                    key={'chat:' + m.id}
                    data-find-row
                    data-find-hidden={hidden ? c.id : undefined}
                    ref={link}
                    className={'rd-outgoing' + (source ? ' rd-highlight' : '')}
                    title={m.text}
                    onClick={(event) => inspectReceipt(event.currentTarget, m.id)}
                  >
                    <Send size={13} />
                    <span>
                      {kinds[m.kind]} to {peers.name(m.to)}
                      {peers.byUser(m) && ' · Sent by you'}
                      {hold(m) && ' · On hold'}
                      {escalations.has(m) && ' · Answer in Inbox'}
                    </span>
                    <span className="rd-ellipsis rd-fill" style={{ minWidth: '8ch' }} data-find-text>
                      {m.text}
                    </span>
                    <ChevronRight size={13} />
                  </button>
                )
              if (m)
                return (
                  <button
                    data-find-row
                    data-find-hidden={hidden ? c.id : undefined}
                    ref={link}
                    className={'rd-row rd-chat-message ' + (source ? 'rd-highlight' : '')}
                    onClick={(event) => inspectReceipt(event.currentTarget, m.id)}
                    key={'chat:' + m.id}
                  >
                    <Avatar agent={peers.worker(m.from)} size={24} />
                    <span className="rd-fill rd-stack rd-tight">
                      <span className="rd-inline rd-wrap rd-tight">
                        <span className="rd-name">{peers.sender(m)}</span>
                        <ArrowRight size={12} />
                        <span className="rd-name">{peers.name(m.to)}</span>
                        <span className="rd-muted">{time(c.at)}</span>
                      </span>
                      <span className="rd-preview" data-find-text>
                        {m.text}
                      </span>
                      <span className="rd-muted">
                        {kinds[m.kind]} · {deliveryLabel(m, hold(m), escalations.has(m))}
                      </span>
                    </span>
                    <ChevronRight size={15} />
                  </button>
                )
              const reply = replies.has(c.id)
              const structured = c.role === 'agent' && c.planningReply && c.text.trimStart().startsWith('{')
              const original = (proposal?.proposal || structured) && (
                <details>
                  <summary>Original response</summary>
                  <div className="rd-copy">{c.text}</div>
                </details>
              )
              return (
                <ChatRow
                  key={'chat:' + c.id}
                  id={c.id}
                  text={c.text}
                  at={c.at}
                  role={c.role}
                  name={user ? 'You' : peer ? 'Incoming message' : displayName}
                  model={sprite ? sprite.model : undefined}
                  effort={sprite ? sprite.effort : undefined}
                  speed={sprite ? sprite.speed : undefined}
                  clock={clock}
                  source={link}
                  hidden={hidden}
                  searchable={!!proposal || !isPlanning(w, c)}
                  canQuote={!w.archived}
                  canFork={canFork && reply}
                  canCite={codex && reply}
                  canShare={!!shareSender && reply}
                  fileRoot={reply ? checkout?.root : undefined}
                  fileTarget={reply ? checkout?.target : undefined}
                  busy={busy && canFork && reply}
                  saved={saved ? saved.id : null}
                  actions={actions}
                  picking={reference.item === c.id}
                  picker={reference.item === c.id && reference.picker}
                  editor={
                    saving === c.id && (
                      <NoteEditor text={c.text} worker={w.id} source={c.id} exit={() => setSaving('')} />
                    )
                  }
                  planning={
                    proposal?.proposal ? (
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
                        {original}
                      </div>
                    ) : drafting ? (
                      <span className="rd-muted">Drafting mission…</span>
                    ) : structured ? (
                      <div className="rd-stack rd-tight">
                        <span className="rd-muted">Mission draft</span>
                        {original}
                      </div>
                    ) : undefined
                  }
                />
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
            {activityText && (
              <button
                type="button"
                className="rd-link rd-turn-link"
                title={activityHint}
                aria-description={activityHint}
                onClick={() => {
                  setSkippedEvent(panel.source)
                  activityTab.current?.focus({ preventScroll: true })
                  setTab('Activity')
                }}
              >
                <Current size={15} aria-hidden="true" />
                <span>{activityText}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            )}
          </>
        )}
        {(tab === 'Chat' || tab === 'Tasks') &&
          w.provider === 'claude' &&
          !blocked &&
          !w.archived &&
          !running &&
          !issue && <ClaudeCode key={w.id + ':' + w.missionVersion} worker={w} />}
        {tab === 'Team' && <TeamReports goals={goals} current={current} />}
        {tab === 'Tasks' && (
          <>
            {!blocked && !w.archived && (
              <button className="rd-btn" onClick={() => open({ kind: 'task', worker: w.id })}>
                <Plus size={15} />
                New task
              </button>
            )}
            {!tasks.length && <p className="rd-muted">No assignments yet.</p>}
            {tasks.filter(active).map((t) => (
              <TaskRow key={t.id} task={t} />
            ))}
            {!!queued.length && <Queue queue={queued} worker={w} />}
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
          <ThreadMailbox
            rows={inbox}
            peers={peers}
            hold={hold}
            escalations={escalations}
            worker={w.id}
            canCompose={codex && !w.archived}
            searching={find.active}
            closeSearch={find.close}
          />
        )}
        {tab === 'Activity' && <ThreadActivity w={w} signal={signal} source={activitySource} />}
      </div>
      {prompts && (
        <SavedPrompts
          initial={prompts.view}
          close={() => setPrompts(undefined)}
          insert={(body) => {
            if (prompts.key !== draft.intentKey || prompts.text !== text) return false
            const value = (!prompts.replace && text ? text.trimEnd() + '\n\n' : '') + body
            if (!putPrompt(value)) return false
            setTab('Chat')
            return true
          }}
        />
      )}
      {w.archived ? (
        <div className="rd-foot">
          <span className="rd-fill">Archived thread</span>
          {codex && (
            <button className="rd-btn" disabled={busy} onClick={() => run('restore', { id: w.id })}>
              Restore
            </button>
          )}
        </div>
      ) : (
        <div className="rd-composer" data-expanded={composerExpanded || undefined}>
          {codex && incoming}
          <AutomaticModels picker={helpers} />
          {!blocked && retry && !busy && (
            <div className="rd-muted" role="status">
              Delivery unconfirmed. Retry the original {retryLabel} or edit to send as new.
            </div>
          )}
          {!blocked && changed && (
            <div className="rd-muted" role="status">
              {draft.turnChanged && 'Turn changed. '}Choose how to send this draft.
              <span className="rd-ellipsis" title={running ? current?.title : undefined}>
                {missingRun
                  ? 'Waiting for the active turn to be identified.'
                  : running
                    ? 'Current turn · ' + (current?.title || (w.run?.delivery ? 'Message' : w.name))
                    : 'No active turn. Send as a new assignment.'}
              </span>
            </div>
          )}
          {notice && (
            <div className="rd-muted" role="status">
              {notice}
            </div>
          )}
          {(showModes || !!queued.length) && (
            <div className="rd-inline rd-wrap rd-send-options">
              {showModes && (
                <div className="rd-inline rd-send-mode" role="group" aria-label="Send as">
                  {/* A held click or Space press must not select the next turn. */}
                  {(running ? codex : !canAppend) && (
                    <button
                      key={JSON.stringify([activeRun?.key, activeRun?.turn])}
                      disabled={missingRun}
                      aria-pressed={!missingRun && !changed && !position}
                      title={running ? 'Change direction during the current turn' : 'Add an assignment'}
                      onClick={() => choose()}
                    >
                      <Send size={13} />
                      {running ? 'Steer now' : 'Assign'}
                    </button>
                  )}
                  <button
                    aria-pressed={!changed && order === 'next'}
                    title="Add a separate task at the front of this queue"
                    onClick={() => choose('next')}
                  >
                    <ListStart size={15} />
                    Queue next
                  </button>
                  {canAppend && (
                    <button
                      aria-pressed={!changed && order === 'last'}
                      title="Add a separate task after existing queued tasks"
                      onClick={() => choose('last')}
                    >
                      <ListEnd size={15} />
                      Queue last
                    </button>
                  )}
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
            className="rd-command-host"
            onKeyDown={(event) => {
              if (
                composerExpanded &&
                event.key === 'Escape' &&
                !event.defaultPrevented &&
                !event.nativeEvent.isComposing &&
                !find.active
              ) {
                event.preventDefault()
                event.stopPropagation()
                resizeComposer()
              }
            }}
            onSubmit={(e) => {
              e.preventDefault()
              send()
            }}
          >
            {commands.list}
            {paths.list}
            {extras.controls}
            <div className="rd-writing">
              <textarea
                {...commands.input}
                {...paths.input}
                id={composerId}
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
                aria-label={'Message ' + displayName}
                rows={2}
                placeholder={composerHint()}
                value={text}
                onChange={(e) => {
                  paths.edited(e)
                  editMessage(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (commands.onKeyDown(e) || paths.onKeyDown(e)) return
                  extras.onKeyDown(e)
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    (!modSend || e.metaKey || e.ctrlKey)
                  ) {
                    e.preventDefault()
                    // Choosing a target with Enter moves focus here before keyup.
                    if (!e.repeat) send()
                  }
                }}
              />
              <button
                type="button"
                className="rd-icon"
                aria-label={composerExpanded ? 'Restore composer' : 'Expand composer'}
                title={composerExpanded ? 'Restore composer (Esc)' : 'Expand composer'}
                aria-controls={composerId}
                aria-expanded={composerExpanded}
                onMouseDown={(event) => event.preventDefault()}
                onClick={resizeComposer}
              >
                {composerExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </button>
            </div>
            <div className="rd-inline rd-tight">
              <button
                type="button"
                className="rd-icon"
                onClick={() => open({ kind: 'task', worker: w.id })}
                disabled={blocked}
                title="New task"
              >
                <CirclePlus size={17} />
              </button>
              {codex && (
                <button type="button" className="rd-icon" onClick={compose} title="Send to a teammate">
                  <Network size={17} />
                </button>
              )}
              {codex && text.trim() && !commands.active && !retry && !changed && (p.demo || p.cwd) && (
                <button
                  key={'files:' + draft.intentKey}
                  type="button"
                  className="rd-btn rd-mini rd-task-files"
                  title="Copy these instructions into a separate editable task with file excerpts. Your chat draft stays here."
                  aria-label="Task with files"
                  disabled={busy}
                  onClick={prepareFileTask}
                >
                  <FilePlus2 size={15} />
                  <span>Task with files</span>
                </button>
              )}
              {codex && !text && (
                <button
                  type="button"
                  title="Thread commands (/)"
                  aria-label="Thread commands"
                  className="rd-icon"
                  disabled={busy}
                  onClick={() => {
                    commands.edited()
                    setText('/')
                    composer.current?.focus()
                  }}
                >
                  <SquareSlash size={16} />
                </button>
              )}
              {paths.button}
              <span className="rd-fill rd-muted rd-ellipsis">
                {text
                  ? temporary
                    ? 'Draft in memory'
                    : 'Draft saved'
                  : modSend
                    ? '⌘ / Ctrl + Enter'
                    : p.demo
                      ? 'Demo'
                      : account.label}
              </span>
              {running && (
                <button
                  className="rd-btn rd-mini"
                  type="button"
                  disabled={busy || transitioning || mismatch}
                  onClick={() => run('interrupt', { worker: w.id, expectedTurnId: w.run?.turn ?? null })}
                >
                  <Square size={11} fill="currentColor" />
                  Interrupt
                </button>
              )}
              <button
                type="submit"
                // A held key must not submit a replacement draft from another tab.
                key={
                  commands.active
                    ? JSON.stringify(['command', commands.selected, draft.intentKey])
                    : 'send:' + draft.intentKey
                }
                className="rd-primary rd-send"
                title={
                  commands.active
                    ? 'Open command (Enter)'
                    : sendLabel + (modSend ? ' (⌘ / Ctrl + Enter)' : ' (Enter)')
                }
                aria-label={commands.active ? 'Open command' : 'Send'}
                aria-description={
                  commands.active
                    ? 'Opens a local control without sending a message.'
                    : queueHint && !retry
                      ? sendLabel + '. ' + queueHint
                      : sendLabel === 'Send'
                        ? undefined
                        : sendLabel
                }
                disabled={
                  !text.trim() ||
                  busy ||
                  (commands.active ? !commands.ready || unsupported(commands.selected) : unavailable)
                }
              >
                {commands.active ? (
                  <ChevronRight size={18} />
                ) : queueLabel || queueHint ? (
                  <ListPlus size={18} />
                ) : (
                  <ArrowUp size={18} />
                )}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}
