import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import Markdown from 'react-markdown'
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUp,
  BookOpenText,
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
  ExternalLink,
  FileDiff,
  FileText,
  GitBranch,
  GitFork,
  Inbox,
  Lightbulb,
  Link2,
  ListChecks,
  ListPlus,
  LoaderCircle,
  MessageSquare,
  Network,
  Pencil,
  Play,
  Plus,
  Quote,
  RefreshCw,
  Reply,
  Send,
  ShieldQuestion,
  SlidersHorizontal,
  Square,
  Terminal,
  Trash2,
  UserRoundPlus,
  X,
} from 'lucide-react'
import { Avatar } from './Avatar'
import { DecisionChooser, DecisionHistory, DecisionRequirements } from './decision-gates'
import { TaskTemplates } from './TaskTemplates'
import { TurnSettings } from './TurnSettings'
import Recovery from './recovery/Recovery'
import { AttemptHistory } from './TaskEvidence'
import { TaskChecks } from './checks/TaskChecks'
import { useGitHubAssignment } from './github/Assignment'
import { DeferredReceipt, DeliveryTiming } from './DeferredDelivery'
import { deliveryLabel } from './messageDelivery'
import { markRepliesRead } from './office/unread'
import { useFileReview } from './FileReview'
import { useTaskDraft } from './useTaskDraft'
import { clearSentDraft, draftKey, useLocalText } from './localDrafts'
import { assignment, blocksWorker, priorityIssue, currentTask, by as byId, label as name } from './model'
import type { DetailProps, Worker, Task, Issue, Message, Note, Panel, Log } from './types'
import './details.css'

type Scope = DetailProps & {
  busy: boolean
  run: (action: string, data?: Record<string, unknown>, done?: (result: any) => void) => Promise<void>
}
const Context = createContext<Scope | null>(null)
const usePanel = () => useContext(Context)!
const time = (timestamp?: number) =>
  timestamp ? new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''
const date = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
const active = (t: Task) => t.status === 'working' || t.status === 'blocked'
const done = (t: Task) => t.status === 'completed' || t.status === 'cancelled'
const submit = (handler: (fields: FormData) => void) => (e: FormEvent<HTMLFormElement>) => {
  e.preventDefault()
  handler(new FormData(e.currentTarget))
}
const value = (fields: FormData, key: string) => String(fields.get(key) || '').trim()
function Rich({ text }: { text: string }) {
  return (
    <div className="rd-md">
      <Markdown
        components={{
          a: ({ href, children }) =>
            href && /^https?:\/\//i.test(href) ? (
              <a href={href} rel="noreferrer" target="_blank">
                {children}
              </a>
            ) : (
              <code>{children}</code>
            ),
          img: ({ alt }) => <span>{alt || 'Image'}</span>,
        }}
      >
        {text}
      </Markdown>
    </div>
  )
}
function Head({
  icon,
  title,
  detail,
  actions,
}: {
  icon: ReactNode
  title: ReactNode
  detail?: ReactNode
  actions?: ReactNode
}) {
  const { close } = usePanel()
  return (
    <div className="rd-head">
      <div className="rd-symbol">{icon}</div>
      <div className="rd-fill">
        <h2>{title}</h2>
        {detail && <div className="rd-muted rd-ellipsis">{detail}</div>}
      </div>
      {actions}
      <button className="rd-icon" type="button" aria-label="Close" title="Close" onClick={close}>
        <X size={18} />
      </button>
    </div>
  )
}
function Footer({
  label,
  icon,
  children,
  disabled = false,
}: {
  label: string
  icon?: ReactNode
  children?: ReactNode
  disabled?: boolean
}) {
  const { close, busy } = usePanel()
  return (
    <div className="rd-foot">
      {children}
      <span className="rd-fill" />
      <button type="button" className="rd-btn" onClick={close}>
        Cancel
      </button>
      <button type="submit" className="rd-primary" disabled={busy || disabled}>
        {busy ? <LoaderCircle className="rd-spin" size={15} /> : icon}
        {label}
      </button>
    </div>
  )
}
function Status({ task }: { task: Task }) {
  return (
    <span className="rd-pill" data-status={task.status}>
      {task.status}
    </span>
  )
}
function OpenWorker({ id, source }: { id: string; source?: string }) {
  const { p, open } = usePanel()
  const w = byId(p, id)
  if (!w) return null
  return (
    <button
      type="button"
      className="rd-identity"
      onClick={() => open({ kind: 'thread', id, source })}
      title={'Open ' + w.name}
    >
      <Avatar skin={w.skin} size={21} />
      <span className="rd-ellipsis">{w.name}</span>
      <ChevronRight size={13} />
    </button>
  )
}
function TaskRow({
  task,
  person = false,
  dependency,
}: {
  task: Task
  person?: boolean
  dependency?: string
}) {
  const { p, open } = usePanel()
  return (
    <button type="button" className="rd-row" onClick={() => open({ kind: 'task', id: task.id })}>
      {person ? <Avatar skin={byId(p, task.worker)?.skin} size={23} /> : <ClipboardList size={16} />}
      <span className="rd-fill">
        {task.title}
        {person && (
          <span className="rd-muted" style={{ display: 'block' }}>
            {name(p, task.worker)}
            {dependency && ' · ' + dependency}
          </span>
        )}
      </span>
      <Status task={task} />
      <ChevronRight size={14} />
    </button>
  )
}
function Delegation({ task, compact = false }: { task: Task; compact?: boolean }) {
  const { p, open } = usePanel()
  const children = p.tasks.filter((t) => t.parent === task.id)
  const live = children.filter((t) => t.status !== 'cancelled')
  const count = live.filter((t) => t.status === 'completed').length
  const issues = p.issues.filter((i) => !i.closed && live.some((t) => t.id === i.task))
  const assign = task.status === 'working' && byId(p, task.worker)?.lead
  const candidates = p.workers.filter((w) => w.id !== task.worker && !w.archived)
  const next = candidates.find((w) => !assignment(p, w)) || candidates[0]
  if (!children.length && !assign) return null
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-inline rd-wrap">
        <span className="rd-name rd-inline">
          <Network size={15} />
          Delegation
        </span>
        {!!live.length && (
          <span className="rd-muted">
            {count} of {live.length} done
          </span>
        )}
        <span className="rd-fill" />
        {assign && (
          <button
            type="button"
            className="rd-link"
            onClick={() =>
              open(next ? { kind: 'task', worker: next.id, source: task.id } : { kind: 'worker' })
            }
          >
            <Plus size={14} />
            {next ? 'Delegate task' : 'Add agent'}
          </button>
        )}
      </div>
      {!!live.length && (
        <div className="rd-progress">
          {live.map((t) => (
            <span key={t.id} data-status={t.status} title={name(p, t.worker) + ' · ' + t.status} />
          ))}
        </div>
      )}
      {compact && !!live.length && (
        <button
          className="rd-link"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => open({ kind: 'task', id: task.id })}
        >
          {issues.length
            ? issues.length + (issues.length === 1 ? ' task needs you' : ' tasks need you')
            : 'View delegated tasks'}
          <ChevronRight size={13} />
        </button>
      )}
      {!compact && children.map((t) => <TaskRow key={t.id} task={t} person />)}
      {!compact &&
        issues.map((i) => (
          <button key={i.id} className="rd-row rd-callout" onClick={() => open({ kind: 'issue', id: i.id })}>
            <CircleAlert size={15} />
            <span className="rd-fill">
              {name(p, i.worker)} · {i.title}
            </span>
            <ChevronRight size={15} />
          </button>
        ))}
    </div>
  )
}
function Missing() {
  return (
    <>
      <Head icon={<CircleAlert size={18} />} title="Item unavailable" />
      <div className="rd-body">This item is no longer part of the project.</div>
    </>
  )
}
function ThreadList({ workers }: { workers: Worker[] }) {
  return workers.map((w) => (
    <option value={w.id} key={w.id}>
      {w.name} · {w.role}
      {w.branch ? ' · ' + w.branch : ''}
    </option>
  ))
}

function Checkout({ worker, withModel = false }: { worker: Worker; withModel?: boolean }) {
  const { p, snapshot, open } = usePanel()
  const branch = worker.branch || p.branch || 'No branch'
  const cwd = worker.cwd || p.cwd
  const id = worker.run ? worker.run.settings?.model : worker.nextSettings?.model
  const model = snapshot?.models?.find((m) => m.id === id)
  return (
    <div className="rd-checkout">
      <details className="rd-fill">
        <summary title={cwd}>
          <GitBranch size={13} />
          <span className="rd-ellipsis">{branch}</span>
          {withModel && (
            <span className="rd-ellipsis rd-muted">
              ·{' '}
              {p.demo
                ? 'Demo'
                : model?.name ||
                  id ||
                  (worker.run && !worker.run.turn && !worker.run.settings ? 'Starting' : 'Model unknown')}
            </span>
          )}
          <ChevronRight size={13} />
        </summary>
        <div className="rd-stack rd-tight">
          <span>
            {p.demo ? 'Example checkout' : worker.cwd ? 'Isolated worktree' : 'Shared checkout'} · {branch}
          </span>
          {cwd && <code>{cwd}</code>}
          {withModel && !p.demo && <TurnSettings worker={worker} />}
          {withModel && !worker.archived && (
            <button className="rd-link" onClick={() => open({ kind: 'worker', id: worker.id })}>
              <Pencil size={12} />
              Edit agent
            </button>
          )}
        </div>
      </details>
      <button type="button" className="rd-link" onClick={() => open({ kind: 'git', worker: worker.id })}>
        <FileDiff size={14} />
        Git changes
      </button>
    </div>
  )
}

function AgentSettings({ source, allowCheckout }: { source?: Worker; allowCheckout: boolean }) {
  const { p, snapshot } = usePanel()
  const [model, setModel] = useState(source?.model || '')
  const [effort, setEffort] = useState(source?.effort || '')
  const [isolated, setIsolated] = useState(!!p.isolated)
  const models = snapshot?.models || []
  const defaultId = p.model || snapshot?.defaultModel
  const selected = models.find((m) => m.id === (model || defaultId))
  const choices = selected?.efforts || []
  const defaultEffort = choices.includes(p.effort || '') ? p.effort : selected?.defaultEffort
  return (
    <>
      {!p.demo && allowCheckout && (
        <div className="rd-stack rd-tight">
          <label className="rd-field">
            Checkout
            <select
              aria-label="Checkout"
              name="checkout"
              value={isolated ? 'isolated' : 'shared'}
              onChange={(e) => setIsolated(e.target.value === 'isolated')}
            >
              <option value="shared">Shared checkout{p.branch ? ' · ' + p.branch : ''}</option>
              <option value="isolated">New isolated Git worktree</option>
            </select>
          </label>
          {isolated && (
            <span className="rd-muted">
              Starts from the latest commit on a new branch. Uncommitted changes stay in the shared checkout.
            </span>
          )}
        </div>
      )}
      {!p.demo && !allowCheckout && (
        <div className="rd-stack rd-tight">
          <span className="rd-name rd-inline">
            <GitBranch size={14} />
            {source?.cwd ? 'Isolated worktree' : 'Shared checkout'} · {source?.branch || p.branch}
          </span>
          <span className="rd-muted">{source?.cwd || p.cwd}</span>
        </div>
      )}
      <details
        className="rd-deps rd-agent-options"
        onToggle={(e) => {
          if (e.currentTarget.open) e.currentTarget.scrollIntoView({ block: 'nearest' })
        }}
      >
        <summary>
          <SlidersHorizontal size={15} />
          {p.demo ? 'Custom instructions' : 'Model, reasoning & instructions'}
          <ChevronRight size={14} />
        </summary>
        <div className="rd-stack">
          {!p.demo && (
            <>
              <label className="rd-field">
                Model
                <select
                  aria-label="Model"
                  name="model"
                  value={model}
                  onChange={(e) => {
                    setModel(e.target.value)
                    setEffort('')
                  }}
                >
                  <option value="">Project default{defaultId ? ' · ' + defaultId : ''}</option>
                  {model && !models.some((m) => m.id === model) && (
                    <option value={model}>{model} · saved</option>
                  )}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="rd-field">
                Reasoning effort
                <select
                  aria-label="Reasoning effort"
                  name="effort"
                  value={effort}
                  onChange={(e) => setEffort(e.target.value)}
                >
                  <option value="">Default{defaultEffort ? ' · ' + defaultEffort : ''}</option>
                  {effort && !choices.includes(effort) && <option value={effort}>{effort} · saved</option>}
                  {choices.map((v) => (
                    <option key={v} value={v}>
                      {v === 'xhigh' ? 'Extra high' : v.charAt(0).toUpperCase() + v.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              {!models.length && (
                <span className="rd-muted">Connect to Codex to choose from your account’s models.</span>
              )}
            </>
          )}
          <label className="rd-field">
            Custom instructions
            <textarea
              rows={3}
              aria-label="Custom instructions"
              name="instructions"
              defaultValue={source?.instructions}
              placeholder="e.g. Keep API changes backward compatible and test error cases."
            />
            <span className="rd-muted">
              {p.demo ? 'Saved in this demo only.' : 'Applies to new assignments for this agent.'}
            </span>
          </label>
        </div>
      </details>
    </>
  )
}

function WorkerForm() {
  const { p, panel, run, open, close, busy } = usePanel()
  const w = byId(p, panel.id),
    fork = byId(p, panel.worker)
  const [importing, setImporting] = useState(false)
  const [items, setItems] = useState<{ id: string; name: string; preview: string }[]>()
  const [importId, setImportId] = useState('')
  const [skin, setSkin] = useState(w?.skin ?? p.workers.length % 6)
  const [workerName, setName] = useState(w?.name || (fork ? fork.name + ' fork' : ''))
  const [lead, setLead] = useState(w?.lead || false)
  const [confirmArchive, setConfirmArchive] = useState(false)
  const currentLead = p.workers.find((x) => x.lead && !x.archived)
  const otherLead = currentLead !== w ? currentLead : undefined
  const [expectedLeadId, expectLead] = useState(currentLead?.id ?? null)
  const changingLead = lead || !!w?.lead
  const leadChanged = changingLead && (currentLead?.id ?? null) !== expectedLeadId
  const currentCount = p.workers.filter((x) => !x.archived).length + (w ? 0 : 1)
  const extra = Math.max((p.workerLimit || 0) - currentCount, 0)
  function getItems() {
    setImporting(true)
    setItems(undefined)
    run('listThreads', {}, (list) =>
      setItems(list.filter((i: { id: string }) => !p.workers.some((x) => x.codex === i.id))),
    )
  }
  function save(fields: FormData) {
    if (leadChanged) return
    const data = {
      name: workerName.trim(),
      role: value(fields, 'role'),
      skin,
      lead,
      expectedLeadId: changingLead ? expectedLeadId : w ? (currentLead?.id ?? null) : undefined,
      model: value(fields, 'model'),
      effort: value(fields, 'effort'),
      instructions: value(fields, 'instructions'),
      isolated: fields.get('checkout') === 'isolated',
    }
    if (w) run('editWorker', { ...data, id: w.id }, () => open({ kind: 'thread', id: w.id }))
    else
      run('worker', { ...data, fork: fork?.id, importId: importing ? importId : undefined }, (id) => {
        if (panel.onWorkerCreated) {
          panel.onWorkerCreated(id)
          close()
          return
        }
        open(
          panel.file || panel.contextDraft
            ? {
                kind: 'task',
                worker: id,
                file: panel.file,
                reviewDraft: panel.reviewDraft,
                contextDraft: panel.contextDraft,
              }
            : { kind: 'thread', id },
        )
      })
  }
  return (
    <>
      <Head
        icon={fork ? <GitFork size={19} /> : w ? <Pencil size={18} /> : <UserRoundPlus size={18} />}
        title={w ? 'Edit agent' : fork ? 'Fork ' + fork.name : importing ? 'Import a thread' : 'Add agent'}
        detail={p.demo ? p.name + ' · Demo' : p.name}
      />
      <form onSubmit={submit(save)} className="rd-form">
        <div className="rd-body">
          {!p.demo && !w && !fork && (
            <div className="rd-tabs">
              <button
                type="button"
                aria-pressed={!importing}
                onClick={() => {
                  setImporting(false)
                  setName('')
                }}
              >
                Create
              </button>
              <button type="button" aria-pressed={importing} onClick={getItems}>
                Import from Codex
              </button>
            </div>
          )}
          {importing && (
            <div className="rd-stack rd-tight">
              <div className="rd-inline rd-space">
                <span className="rd-name">Threads in this repository</span>
                <button
                  type="button"
                  className="rd-icon"
                  disabled={busy}
                  onClick={getItems}
                  title="Refresh threads"
                >
                  <RefreshCw size={14} />
                </button>
              </div>
              {busy && !items ? (
                <div className="rd-muted">Reading Codex threads…</div>
              ) : items?.length ? (
                <select
                  required
                  aria-label="Codex thread"
                  value={importId}
                  onChange={(e) => {
                    const selected = items.find((it) => it.id === e.target.value)
                    setImportId(e.target.value)
                    setName((selected?.name || selected?.preview || '').slice(0, 28))
                  }}
                >
                  <option value="">Select a thread</option>
                  {items.map((it) => (
                    <option key={it.id} value={it.id}>
                      {it.name || it.preview || it.id}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="rd-muted">
                  {items
                    ? 'No other Codex threads found here.'
                    : 'Could not load threads. Refresh to try again.'}
                </div>
              )}
            </div>
          )}
          {fork && (
            <div className="rd-box">
              The new thread inherits {fork.name}’s conversation. Its assignments stay separate.
            </div>
          )}
          <div className="rd-stack rd-tight">
            <span className="rd-name">Appearance</span>
            <div className="rd-avatars">
              {Array.from({ length: 6 }, (_, i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={skin === i}
                  aria-label={'Appearance ' + (i + 1)}
                  onClick={() => setSkin(i)}
                >
                  <Avatar skin={i} size={34} />
                </button>
              ))}
            </div>
          </div>
          <label className="rd-field">
            Agent name
            <input
              required
              autoFocus={!importing}
              value={workerName}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Nova"
              autoComplete="off"
            />
          </label>
          <label className="rd-field">
            Role or purpose
            <input
              name="role"
              required
              defaultValue={w?.role || fork?.role}
              placeholder="e.g. Frontend development"
            />
          </label>
          <div className="rd-box">
            <label className="rd-check">
              <input
                type="checkbox"
                checked={lead}
                onChange={(e) => {
                  setLead(e.target.checked)
                  expectLead(currentLead?.id ?? null)
                }}
              />
              <Crown size={15} />
              <span className="rd-name">Team lead</span>
            </label>
            <p className="rd-muted">
              {lead && otherLead ? 'Replaces ' + otherLead.name + ' as lead. ' : ''}Leads can delegate tasks
              to teammates.
              {lead &&
                (extra
                  ? ' This project has room for ' + extra + ' more agents.'
                  : ' The lead can only use existing agents.')}
            </p>
            {leadChanged && (
              <div className="rd-warn" role="alert">
                {currentLead
                  ? currentLead.name + ' is now the team lead.'
                  : 'The project no longer has a lead.'}{' '}
                <button type="button" className="rd-link" onClick={() => expectLead(currentLead?.id ?? null)}>
                  {lead ? 'Confirm lead selection' : 'Confirm removal'}
                </button>
              </div>
            )}
            {lead && !p.demo && (
              <button
                type="button"
                className="rd-link"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => open({ kind: 'settings' })}
              >
                Agent limits
                <ChevronRight size={13} />
              </button>
            )}
          </div>
          <AgentSettings source={w || fork} allowCheckout={!w && !fork && !importing && !panel.file} />
          {w && !w.archived && (
            <div className="rd-inline rd-wrap">
              {confirmArchive ? (
                <>
                  <span className="rd-muted rd-fill">Archive this thread{p.demo ? '' : ' in Codex'}?</span>
                  <button type="button" className="rd-btn rd-mini" onClick={() => setConfirmArchive(false)}>
                    Keep
                  </button>
                  <button
                    type="button"
                    className="rd-danger rd-mini"
                    disabled={busy}
                    onClick={() => run('archive', { id: w.id }, close)}
                  >
                    Archive
                  </button>
                </>
              ) : (
                <button type="button" className="rd-link rd-warn" onClick={() => setConfirmArchive(true)}>
                  <Archive size={14} />
                  Archive thread
                </button>
              )}
            </div>
          )}
        </div>
        <Footer
          disabled={leadChanged || !workerName.trim() || (importing && !importId)}
          label={w ? 'Save changes' : fork ? 'Fork thread' : importing ? 'Import thread' : 'Create agent'}
          icon={w ? <Check size={15} /> : fork ? <GitFork size={15} /> : <Plus size={16} />}
        />
      </form>
    </>
  )
}

function DependencyChoice({
  task,
  form,
  assigned,
}: {
  task: Task
  form: ReturnType<typeof useTaskDraft>
  assigned?: Worker
}) {
  const { p } = usePanel()
  const chosen = form.deps.includes(task.id)
  const requireCode = form.codeDeps.includes(task.id)
  const otherCheckout = (byId(p, task.worker)?.cwd || p.cwd) !== (assigned?.cwd || p.cwd)
  return (
    <div>
      <label className="rd-check">
        <input
          type="checkbox"
          name="deps"
          value={task.id}
          checked={chosen}
          onChange={(e) => form.select(task.id, e.target.checked, requireCode)}
        />
        <span className="rd-fill">
          {task.title}
          <span className="rd-muted" style={{ display: 'block' }}>
            {name(p, task.worker)}
            {otherCheckout && ' · Different checkout'}
          </span>
        </span>
        <Status task={task} />
      </label>
      {chosen && (
        <div className="rd-dep-options">
          <div className="rd-inline rd-wrap rd-tight">
            <label className="rd-check">
              <input
                type="radio"
                name={'condition-' + task.id}
                checked={!requireCode}
                onChange={() => form.select(task.id, true, false)}
              />
              Result available
            </label>
            <label className="rd-check">
              <input
                type="radio"
                name={'condition-' + task.id}
                checked={requireCode}
                onChange={() => form.select(task.id, true, true)}
                disabled={p.demo}
              />
              Code present
            </label>
            {requireCode && <input type="hidden" value={task.id} name="codeDeps" />}
          </div>
          <p className="rd-muted">
            {p.demo
              ? 'Demo tasks share results only.'
              : requireCode
                ? 'Requires a new commit in a clean checkout without overlapping work. ' +
                  (assigned?.name || 'The agent') +
                  ' must have that commit with matching files in a clean checkout. Relay won’t merge changes.'
                : 'Share the result when complete. Files stay in their checkout.'}
          </p>
        </div>
      )}
    </div>
  )
}
function RecoveryOption({ task, message }: { task?: Task; message?: Message }) {
  const { p, act } = usePanel()
  if (p.demo) return null
  const attempt = (task || message)?.attempts?.at(-1)
  if (!attempt || !['failed', 'interrupted'].includes(attempt.status)) return null
  if (task && (task.worker !== attempt.worker || !['failed', 'interrupted'].includes(task.status)))
    return null
  if (message && (message.to !== attempt.worker || message.dismissed || message.attempt !== attempt.id))
    return null
  const owner = byId(p, attempt.worker)
  if (!owner || owner.archived || owner.run || attempt.cwd !== (owner.cwd || p.cwd)) return null
  return (
    <Recovery
      key={attempt.id}
      act={act}
      attempt={attempt}
      worker={owner.id}
      task={task?.id}
      message={message?.id}
    />
  )
}

function TaskPanel() {
  const { p, panel, parentPanel, run, act, open, close, busy, foreground } = usePanel()
  const t = p.tasks.find((x) => x.id === panel.id)
  const parent = p.tasks.find((x) => x.id === (t?.parent || panel.source))
  const [edit, setEdit] = useState(!panel.id || panel.tab === 'edit')
  const [review, setReview] = useState<{ intent: 'move' | 'cancel'; target: string }>()
  // A diff can describe uncommitted files found in this checkout only.
  const fileOwner = byId(p, panel.worker)
  const people = p.workers.filter(
    (x) =>
      !x.archived &&
      x.id !== parent?.worker &&
      (!panel.file || (x.cwd || p.cwd) === (fileOwner?.cwd || p.cwd)),
  )
  const copy = p.tasks.find((x) => x.id === panel.task)
  const source = t || copy
  const savedLink = t?.github || panel.github
  const draft = panel.reviewDraft
  const excerpt = !!(panel.file && panel.contextDraft && !draft && parentPanel?.kind !== 'git')
  const form = useTaskDraft(parentPanel, panel, {
    worker: t?.worker || panel.worker || copy?.worker || people[0]?.id || '',
    deps: t?.deps || [],
    codeDeps: t?.codeDeps || [],
    decisionRefs: t?.decisionRefs || [],
    acceptedRefs: t?.decisionRefs || [],
    assignmentVersion: t?.assignmentVersion,
    github: savedLink,
    fileEvidence: panel.fileEvidence,
    linked: !!savedLink,
    requireCheck: !!source?.requireCheck,
    checkGeneration: t?.checkGeneration ?? null,
    delegate: false,
    content: {
      title:
        source?.title || draft?.title || (panel.file && !excerpt ? 'Review changes to ' + panel.file : ''),
      context: source?.context || draft?.context || panel.contextDraft || '',
      files: source?.files || draft?.files || panel.file || '',
      expected: source?.expected || draft?.expected || '',
      review: source ? !!source.review : !!p.defaultReview,
    },
  })
  const fileReview = useFileReview(p, form, act, foreground)
  const github = edit ? form.github : savedLink
  const githubAssignment = useGitHubAssignment(p, panel, form.linked)
  const { worker, setWorker, content, setContent } = form
  const stale = !!t && t.assignmentVersion !== form.assignmentVersion
  const locked = !!t && (active(t) || done(t) || t.checkRuns?.at(-1)?.status === 'running')
  if (panel.id && !t) return <Missing />
  const needs = t && priorityIssue(p.issues.filter((i) => i.task === t.id && blocksWorker(i)))
  const peers = p.messages.filter(
    (m) =>
      m.from === t?.worker &&
      m.kind === 'question' &&
      m.state !== 'acted' &&
      !m.dismissed &&
      (!m.task || m.task === t?.id),
  )
  const assigned = people.find((w) => w.id === worker)
  const slots = Math.max(0, (p.workerLimit || 0) - p.workers.filter((w) => !w.archived).length)
  const blankGoal = !!content.title && !content.title.trim()
  function save(fields: FormData) {
    if (!assigned || stale || locked || githubAssignment.blocked || !value(fields, 'title')) return
    const direction = fields.has('delegate')
      ? 'Break this goal into independently verifiable tasks. Delegate with relay_delegate, then review the results and report what remains.'
      : ''
    const context = [value(fields, 'context'), direction].filter(Boolean).join('\n')
    const data = {
      worker,
      title: value(fields, 'title'),
      context,
      expected: value(fields, 'expected'),
      files: value(fields, 'files'),
      deps: fields.getAll('deps'),
      codeDeps: fields.getAll('codeDeps'),
      decisionRefs: form.decisionRefs,
      expectedDecisionRefs: t && form.acceptedRefs,
      expectedAssignmentVersion: t && form.assignmentVersion,
      ...(!p.demo && { requireCheck: form.requireCheck, expectedCheckGeneration: t && form.checkGeneration }),
      ...(github ? { github: form.linked ? github : null } : {}),
      ...githubAssignment.fields,
      review: fields.has('review'),
    }
    fileReview.verify(() =>
      run(
        t ? 'editTask' : 'task',
        { ...data, id: t?.id, parent: parent?.id },
        parent ? () => open({ kind: 'task', id: parent.id }) : close,
      ),
    )
  }
  function dependsOn(x: Task, seen = new Set<string>()): boolean {
    if (seen.has(x.id)) return false
    seen.add(x.id)
    return (
      x.id === t?.id ||
      x.id === parent?.id ||
      x.deps.some((key) => {
        const dep = p.tasks.find((v) => v.id === key)
        return dep ? dependsOn(dep, seen) : false
      })
    )
  }
  const dependencies = p.tasks.filter(
    (v) => v.id !== t?.id && ((v.status !== 'cancelled' && !dependsOn(v)) || t?.deps.includes(v.id)),
  )
  if (edit)
    return (
      <>
        <Head
          icon={<ListChecks size={19} />}
          title={t ? 'Edit task' : parent ? 'Delegate task' : 'New task'}
          detail={parent ? name(p, parent.worker) + ' · ' + parent.title : p.name}
        />
        {!people.length && panel.file && fileOwner?.cwd ? (
          <div className="rd-body">
            <p>Restore the agent for this worktree to assign the task.</p>
            <OpenWorker id={fileOwner.id} />
          </div>
        ) : !people.length ? (
          <div className="rd-body">
            <p>
              {panel.file
                ? 'Add an agent in the shared checkout to work on this file.'
                : 'Add an agent to own this task.'}
            </p>
            <button
              className="rd-primary"
              onClick={() =>
                open({
                  kind: 'worker',
                  file: panel.file,
                  onWorkerCreated: setWorker,
                })
              }
            >
              <Plus size={16} />
              Add agent
            </button>
          </div>
        ) : (
          <form className="rd-form" onSubmit={submit(save)}>
            <div className="rd-body">
              {stale && (
                <div role="alert" className="rd-box rd-callout">
                  This assignment changed in another tab. Your draft is still here. Reloading replaces it with
                  the latest assignment.
                  <button type="button" className="rd-btn rd-mini" onClick={form.reload}>
                    Reload assignment
                  </button>
                </div>
              )}
              {locked && (
                <p className="rd-muted" role="status">
                  This assignment is no longer available to edit. Your draft is still here.
                </p>
              )}
              <TaskTemplates
                key={form.assignmentVersion}
                project={p.id}
                defaultReview={!!p.defaultReview}
                content={content}
                apply={setContent}
              />
              <label className="rd-field">
                Goal
                <textarea
                  autoFocus
                  required
                  name="title"
                  rows={2}
                  placeholder="What should the agent accomplish?"
                  value={content.title}
                  onChange={(e) => setContent({ ...content, title: e.target.value })}
                  aria-invalid={blankGoal}
                />
                {blankGoal && (
                  <span className="rd-muted" role="alert">
                    Enter a goal before assigning this task.
                  </span>
                )}
              </label>
              <label className="rd-field">
                Assign to
                <span className="rd-inline">
                  <Avatar skin={assigned?.skin} size={30} />
                  <select value={assigned?.id || ''} required onChange={(e) => setWorker(e.target.value)}>
                    {!assigned && (
                      <option value="" disabled>
                        Agent unavailable · Choose another
                      </option>
                    )}
                    <ThreadList workers={people} />
                  </select>
                </span>
                {panel.file && (
                  <span className="rd-muted">
                    Showing agents in {assigned?.branch || p.branch || 'this checkout'}.
                  </span>
                )}
              </label>
              {!t && assigned?.lead && !p.demo && (
                <div className="rd-stack rd-tight">
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      name="delegate"
                      checked={form.delegate}
                      onChange={(e) => form.update({ delegate: e.target.checked })}
                      disabled={people.length === 1 && !slots}
                    />
                    <span>Ask {assigned.name} to plan and delegate this work</span>
                  </label>
                  <div className="rd-inline rd-wrap">
                    <span className="rd-muted rd-fill">
                      {slots
                        ? 'Can add up to ' + slots + ' more agent' + (slots === 1 ? '' : 's') + '.'
                        : people.length > 1
                          ? 'Can assign to existing teammates.'
                          : 'Raise the limit or add another agent first.'}
                    </span>
                    <button className="rd-link" type="button" onClick={() => open({ kind: 'settings' })}>
                      Agent limits
                      <ChevronRight size={13} />
                    </button>
                  </div>
                </div>
              )}
              {github && (
                <label className="rd-check">
                  <input
                    type="checkbox"
                    checked={form.linked}
                    onChange={(e) => form.update({ linked: e.target.checked })}
                  />
                  <span className="rd-fill rd-stack rd-tight">
                    <span>
                      Link to {github.repo} · {github.kind === 'pr' ? 'PR' : 'Issue'} #{github.number}
                    </span>
                    <span className="rd-muted">Changing the link leaves your context text intact.</span>
                  </span>
                </label>
              )}
              {githubAssignment.notice}
              <label className="rd-field">
                Context
                <textarea
                  name="context"
                  rows={2}
                  placeholder="Constraints, links, or details for this task"
                  value={content.context}
                  onChange={(e) => setContent({ ...content, context: e.target.value })}
                />
              </label>
              <label className="rd-field">
                Expected result
                <input
                  name="expected"
                  placeholder="Verified changes and a summary"
                  value={content.expected}
                  onChange={(e) => setContent({ ...content, expected: e.target.value })}
                />
              </label>
              <label className="rd-field">
                File scope
                <input
                  name="files"
                  placeholder="src/auth, tests/session.test.ts"
                  value={content.files}
                  onChange={(e) => setContent({ ...content, files: e.target.value })}
                />
                <span className="rd-muted">
                  Separate files or folders with commas to flag overlapping work.
                </span>
              </label>
              <label className="rd-check">
                <input
                  type="checkbox"
                  name="review"
                  checked={content.review}
                  onChange={(e) => setContent({ ...content, review: e.target.checked })}
                />
                <span>Ask me to review the result before marking this task complete</span>
              </label>
              {!p.demo && (
                <>
                  <label className="rd-check">
                    <input
                      type="checkbox"
                      name="requireCheck"
                      checked={form.requireCheck}
                      onChange={(e) => form.update({ requireCheck: e.target.checked })}
                    />
                    <span>Require a passing check before starting</span>
                  </label>
                  {form.requireCheck && (
                    <span className="rd-muted">
                      After saving, open the task or Inbox to review and run a command in the assigned agent’s
                      clean Git checkout. Editing this task requires a fresh check.
                    </span>
                  )}
                </>
              )}
              <DecisionChooser
                key={form.assignmentVersion}
                p={p}
                selected={form.decisionRefs}
                onChange={(decisionRefs) => form.update({ decisionRefs })}
              />
              {dependencies.length > 0 && (
                <details className="rd-deps" open={!!form.deps.length}>
                  <summary>
                    <Link2 size={15} />
                    Start after…
                    <ChevronRight size={14} />
                  </summary>
                  <div className="rd-choices">
                    {dependencies.map((v) => (
                      <DependencyChoice key={v.id} task={v} form={form} assigned={assigned} />
                    ))}
                  </div>
                </details>
              )}
              {fileReview.notice}
            </div>
            <Footer
              disabled={
                !assigned || blankGoal || stale || locked || githubAssignment.blocked || fileReview.blocked
              }
              label={t ? 'Save changes' : parent ? 'Delegate task' : 'Assign task'}
              icon={t ? <Check size={15} /> : <ArrowRight size={15} />}
            />
          </form>
        )}
      </>
    )
  if (!t) return <Missing />
  const deps = p.tasks.filter((v) => t.deps.includes(v.id) && v.parent !== t.id)
  const checking = t.checkRuns?.at(-1)?.status === 'running'
  const turn = byId(p, t.worker)?.run
  const target = {
    id: t.id,
    expectedWorker: t.worker,
    expectedAssignmentVersion: t.assignmentVersion,
    expectedStatus: t.status,
    expectedTurnId: turn?.task === t.id ? (turn.turn ?? null) : null,
  }
  const reviewed = JSON.stringify(target)
  const changed = !!review && review.target !== reviewed
  // A status change permanently invalidates an open confirmation, even if
  // the same worker or queue position is restored in a later snapshot.
  if (changed && review.target) setReview({ ...review, target: '' })
  const moving = review?.intent === 'move' && !changed
  const cancel = review?.intent === 'cancel' && !changed

  const editable = !checking && !active(t) && !done(t)
  const queue = p.tasks.filter((x) => x.worker === t.worker && x.status === 'queued')
  return (
    <>
      <Head
        icon={<ClipboardList size={18} />}
        title="Task details"
        detail={p.name}
        actions={
          <>
            <button className="rd-btn rd-mini" onClick={() => open({ kind: 'task', task: t.id })}>
              Reuse task
            </button>
            {editable && (
              <button
                className="rd-btn rd-mini"
                onClick={() => {
                  form.reload()
                  setEdit(true)
                }}
              >
                <Pencil size={13} />
                Edit
              </button>
            )}
          </>
        }
      />
      <div className="rd-body">
        <div className="rd-inline rd-space">
          <OpenWorker id={t.worker} />
          <Status task={t} />
        </div>
        <h3 className="rd-title">{t.title}</h3>
        {github && (
          <button
            className="rd-link rd-wrap"
            type="button"
            onClick={() => open({ kind: 'github', github, worker: t.worker })}
          >
            <GitBranch size={14} />
            Open {github.repo} · {github.kind === 'pr' ? 'PR' : 'Issue'} #{github.number}
            <ChevronRight size={14} />
          </button>
        )}
        {t.status === 'queued' && (
          <div className="rd-inline rd-wrap rd-box">
            <Clock3 size={15} />
            <span className="rd-fill">
              Queue position {queue.indexOf(t) + 1} of {queue.length}
            </span>
            {queue[0] !== t && (
              <button
                className="rd-btn rd-mini"
                disabled={busy}
                onClick={() => run('prioritize', { id: t.id, worker: t.worker })}
              >
                <ArrowUp size={14} />
                Move to front
              </button>
            )}
          </div>
        )}
        {byId(p, t.worker) && <Checkout worker={byId(p, t.worker)!} />}
        <TaskChecks p={p} task={t} act={act} focusRun={panel.tab === 'checks' ? panel.source : undefined} />
        <DecisionRequirements
          p={p}
          task={t}
          open={open}
          busy={busy}
          onConfirm={
            editable
              ? (ref, revision) => {
                  run('confirmDecision', { task: t.id, id: ref.id, previousRevision: ref.revision, revision })
                }
              : undefined
          }
        />
        {(t.waitReason || (t.status === 'waiting' && !!t.codeDeps?.length)) && (
          <div className="rd-box rd-callout">
            <span className="rd-name rd-inline">
              <Clock3 size={15} />
              Waiting for prerequisites
            </span>
            <span>
              {t.waitReason ||
                'Relay will check for the required commits when all prerequisite tasks finish.'}
            </span>
            {t.status === 'waiting' && !!t.codeDeps?.length && (
              <>
                <p>Once the required commits are in this checkout, recheck to start eligible work.</p>
                <button
                  className="rd-btn rd-mini"
                  disabled={busy}
                  onClick={() => run('recheck', { task: t.id })}
                >
                  <RefreshCw size={14} />
                  Recheck code
                </button>
              </>
            )}
          </div>
        )}
        {needs && (
          <button className="rd-row rd-callout" onClick={() => open({ kind: 'issue', id: needs.id })}>
            <CircleAlert size={15} />
            <span className="rd-fill">{needs.title}</span>
            <ChevronRight size={14} />
          </button>
        )}
        {t.context && <Block label="Context" text={t.context} />}
        {t.expected && <Block label="Expected result" text={t.expected} />}
        {t.review && <span className="rd-muted">Requires your review before dependent tasks can start.</span>}
        {t.files && <Block label="File scope" text={t.files} />}
        {parent && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Delegated from</span>
            <TaskRow task={parent} person />
          </div>
        )}
        <Delegation task={t} />
        {!!deps.length && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Prerequisites</span>
            {deps.map((v) => (
              <TaskRow
                task={v}
                key={v.id}
                person
                dependency={t.codeDeps?.includes(v.id) ? 'Requires code' : 'Result only'}
              />
            ))}
          </div>
        )}
        {!done(t) &&
          peers.map((m) => (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <CircleHelp size={15} />
              <span className="rd-fill">Waiting for {name(p, m.to)}</span>
              <ChevronRight size={14} />
            </button>
          ))}
        {t.result && (
          <div className="rd-box">
            <span className="rd-name">Result</span>
            <Rich text={t.result} />
          </div>
        )}
        <AttemptHistory p={p} open={open} attempts={t.attempts} />
        <RecoveryOption task={t} />
        {t.status === 'completed' && t.result && !byId(p, t.worker)?.archived && (
          <button
            className="rd-btn"
            onClick={() => open({ kind: 'message', worker: t.worker, tab: 'handoff', task: t.id })}
          >
            <Send size={14} />
            Hand off result
          </button>
        )}
        {p.messages
          .filter((m) => m.task === t.id && m.kind === 'handoff')
          .map((m) => (
            <button className="rd-row" key={m.id} onClick={() => open({ kind: 'message', id: m.id })}>
              <Network size={15} />
              <span className="rd-fill">
                Handoff to {name(p, m.to)} · {deliveryLabel(m)}
              </span>
              <ChevronRight size={14} />
            </button>
          ))}
        {!done(t) && !checking && (
          <div className="rd-stack">
            {changed && (
              <span role="status" className="rd-muted">
                The assignment changed. Review it again.
              </span>
            )}
            {moving && (
              <div className="rd-box">
                <label className="rd-field">
                  Reassign to
                  <select value={assigned?.id || ''} onChange={(e) => setWorker(e.target.value)}>
                    {!assigned && (
                      <option value="" disabled>
                        Choose an active agent
                      </option>
                    )}
                    <ThreadList workers={people} />
                  </select>
                </label>
                {active(t) && (
                  <p className="rd-muted">This interrupts the current assignment before it moves.</p>
                )}
                <button
                  className="rd-primary"
                  disabled={busy || !assigned || t.worker === worker}
                  onClick={() => run('reassign', { ...target, worker }, close)}
                >
                  Reassign task
                </button>
              </div>
            )}
            {cancel ? (
              <div className="rd-box">
                <span>Cancel this task? Changes already made will stay in the repository.</span>
                <div className="rd-inline">
                  <button className="rd-btn rd-mini" onClick={() => setReview(undefined)}>
                    Keep task
                  </button>
                  <button
                    className="rd-danger rd-mini"
                    disabled={busy}
                    onClick={() => run('cancel', target, close)}
                  >
                    Confirm cancellation
                  </button>
                </div>
              </div>
            ) : (
              <div className="rd-inline rd-wrap">
                {people.length > 1 && (
                  <button
                    className="rd-btn rd-mini"
                    onClick={() => setReview(moving ? undefined : { intent: 'move', target: reviewed })}
                  >
                    {moving ? 'Keep assignee' : 'Reassign'}
                  </button>
                )}
                {active(t) && (
                  <button
                    className="rd-btn rd-mini"
                    disabled={busy}
                    onClick={() => run('interrupt', { ...target, worker: t.worker }, close)}
                  >
                    <Square size={12} />
                    Interrupt
                  </button>
                )}
                <button
                  className="rd-link rd-warn"
                  onClick={() => setReview({ intent: 'cancel', target: reviewed })}
                >
                  Cancel task
                </button>
                <span className="rd-fill" />
                {p.demo && t.status === 'working' && (
                  <button
                    className="rd-primary rd-mini"
                    disabled={busy}
                    onClick={() => run('complete', { id: t.id }, close)}
                  >
                    <Check size={14} />
                    Complete demo task
                  </button>
                )}
                {['failed', 'interrupted'].includes(t.status) && (
                  <button
                    className="rd-primary rd-mini"
                    disabled={busy}
                    onClick={() => run('resume', { id: t.id }, close)}
                  >
                    <Play size={13} />
                    Resume
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </>
  )
}
function Block({ label, text }: { label: string; text: string }) {
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-name">{label}</div>
      <div className="rd-copy">{text}</div>
    </div>
  )
}

const kinds: Record<string, string> = { message: 'Message', question: 'Question', handoff: 'Handoff' }
function ComposeMessage() {
  const { p, panel, run, open } = usePanel()
  const origin = p.tasks.find((t) => t.id === panel.task)
  const people = p.workers.filter((w) => !w.archived)
  const [from, setFrom] = useState(panel.worker || '')
  const [to, setTo] = useState(panel.source || people.find((x) => x.id !== from)?.id || '')
  const [kind, setKind] = useState(kinds[panel.tab || ''] ? panel.tab! : 'message')
  const handoff = kind === 'handoff',
    question = kind === 'question'
  function save(fields: FormData) {
    const data = {
      from: from || undefined,
      to,
      kind,
      text: value(fields, 'text'),
      files: value(fields, 'files'),
      remaining: value(fields, 'remaining'),
      task: origin?.worker === from ? origin.id : undefined,
      ...(!question && fields.has('defer') && { defer: true }),
    }
    run('message', data, (id) => open({ kind: 'message', id }))
  }
  return (
    <>
      <Head icon={<Send size={17} />} title={'New ' + kind} detail={p.name} />
      <form onSubmit={submit(save)} className="rd-form">
        <div className="rd-body">
          <div className="rd-tabs">
            {Object.entries(kinds).map(([id, title]) => (
              <button key={id} type="button" aria-pressed={kind === id} onClick={() => setKind(id)}>
                {title}
              </button>
            ))}
          </div>
          <div className="rd-pair">
            <label className="rd-field">
              From
              <select
                value={from}
                onChange={(e) => {
                  const next = e.target.value
                  setFrom(next)
                  if (next === to || !to) setTo(people.find((x) => x.id !== next)?.id || '')
                }}
              >
                <option value="">You</option>
                <ThreadList workers={people} />
              </select>
            </label>
            <label className="rd-field">
              To
              <select value={to} required onChange={(e) => setTo(e.target.value)}>
                {!to && <option value="">Choose a thread</option>}
                <ThreadList workers={people.filter((x) => x.id !== from)} />
              </select>
            </label>
          </div>
          {!to && (
            <button type="button" className="rd-btn" onClick={() => open({ kind: 'worker' })}>
              <UserRoundPlus size={15} />
              Create a recipient
            </button>
          )}
          <label className="rd-field">
            {handoff ? 'Result' : kinds[kind]}
            <textarea
              autoFocus
              required
              rows={4}
              name="text"
              defaultValue={origin?.result}
              placeholder={
                handoff
                  ? 'What is ready to use?'
                  : question
                    ? 'What do you need to unblock the work?'
                    : 'Share a finding or change of direction…'
              }
            />
          </label>
          <label className="rd-field">
            Relevant files
            <input name="files" defaultValue={origin?.files} placeholder="src/types/user.ts" />
          </label>
          {handoff && (
            <label className="rd-field">
              Remaining work
              <textarea
                required
                name="remaining"
                rows={2}
                placeholder="What should the recipient pick up next?"
              />
            </label>
          )}
          {!question && <DeliveryTiming />}
          {question && from && (
            <p className="rd-muted">
              {name(p, from)} will wait for a reply before taking its next assignment.
            </p>
          )}
          {from && <p className="rd-muted">This will be sent on behalf of {name(p, from)}.</p>}
        </div>
        <Footer label={'Send ' + kind} disabled={!to} icon={<Send size={14} />} />
      </form>
    </>
  )
}
function MessageDetail({ m }: { m: Message }) {
  const { p, run, open, close, busy } = usePanel()
  const question = m.kind === 'question'
  const [respond, setRespond] = useState(false)
  const origin = p.tasks.find((t) => t.id === m.task)
  const reply = p.messages.find((q) => q.replyTo === m.id)
  const names = ['Sent', 'Received', 'Acted on']
  const times = [m.at, m.receivedAt, m.actedAt]
  const current = ['sent', 'received', 'acted'].indexOf(m.state)
  return (
    <>
      <Head
        icon={
          question ? (
            <CircleHelp size={18} />
          ) : m.kind === 'handoff' ? (
            <Network size={18} />
          ) : (
            <MessageSquare size={18} />
          )
        }
        title={kinds[m.kind] || 'Message'}
        detail={date(m.at)}
      />
      <div className="rd-body">
        <div className="rd-inline rd-wrap">
          {m.from ? <OpenWorker id={m.from} /> : <span className="rd-name">You</span>}
          <ArrowRight size={15} />
          <OpenWorker id={m.to} />
        </div>
        {m.from && m.createdByUser && (
          <p className="rd-muted">You sent this on behalf of {name(p, m.from)}.</p>
        )}
        <div className="rd-box">
          <Rich text={m.text} />
        </div>
        {m.replyTo && (
          <button className="rd-link" onClick={() => open({ kind: 'message', id: m.replyTo })}>
            View original question
            <ChevronRight size={13} />
          </button>
        )}
        {m.files && <Block label="Relevant files" text={m.files} />}
        {m.remaining && <Block label="Remaining work" text={m.remaining} />}
        <div className="rd-track">
          {names.map((label, index) => (
            <div key={label} data-reached={index <= current}>
              <span>{index <= current ? <Check size={13} /> : <Clock3 size={13} />}</span>
              {label}
              <small>{time(times[index])}</small>
            </div>
          ))}
        </div>
        <DeferredReceipt
          p={p}
          message={m}
          open={open}
          busy={busy}
          dismiss={() => run('dismissDeferred', { id: m.id })}
        />
        {m.failed && (
          <div className="rd-box rd-callout">Delivery needs review. Check the inbox before resending.</div>
        )}
        {m.dismissed ? (
          <div className="rd-muted">
            {question ? 'This question is no longer waiting for an answer.' : 'This delivery was dismissed.'}
          </div>
        ) : m.result ? (
          <div className="rd-box rd-success">
            <Block label={question ? 'Answer' : 'Action taken'} text={m.result} />
          </div>
        ) : (
          current === 1 && (
            <div className="rd-muted">
              {name(p, m.to)} received this {m.kind}.{' '}
              {question ? 'Waiting for a response.' : 'The thread has not reported taking action yet.'}
            </div>
          )
        )}
        {m.actedByUser && (
          <span className="rd-muted">You recorded this {question ? 'answer' : 'action'}.</span>
        )}
        {reply && (
          <button className="rd-link" onClick={() => open({ kind: 'message', id: reply.id })}>
            View reply
            <ChevronRight size={13} />
          </button>
        )}
        {origin && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Related task</span>
            <TaskRow task={origin} person />
            {m.kind === 'handoff' && <AttemptHistory p={p} open={open} attempts={origin.attempts} />}
          </div>
        )}
        {m.attempts?.length ? (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Recipient activity</span>
            <AttemptHistory p={p} open={open} attempts={m.attempts} />
            <RecoveryOption message={m} />
          </div>
        ) : null}
        {respond ? (
          <form
            className="rd-stack"
            onSubmit={submit((data) => run('ack', { id: m.id, result: value(data, 'result') }, close))}
          >
            <label className="rd-field">
              {question ? 'Answer for ' + name(p, m.to) : 'What action did ' + name(p, m.to) + ' take?'}
              <textarea autoFocus rows={3} required name="result" />
            </label>
            <div className="rd-inline rd-wrap">
              <button className="rd-btn" type="button" onClick={() => setRespond(false)}>
                Cancel
              </button>
              <button className="rd-primary" type="submit" disabled={busy}>
                {question ? 'Submit answer' : 'Record action'}
              </button>
            </div>
          </form>
        ) : (
          <div className="rd-inline rd-wrap">
            {m.from && (!question || current !== 1) && (
              <button
                className="rd-btn"
                onClick={() => open({ kind: 'message', worker: m.to, source: m.from })}
              >
                <Reply size={14} />
                Reply
              </button>
            )}
            <span className="rd-fill" />
            {current === 1 && !m.dismissed && (
              <button className="rd-primary" onClick={() => setRespond(true)}>
                {question ? <Reply size={14} /> : <Check size={14} />}
                {question ? 'Answer question' : 'Record action'}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  )
}
function IssueDetail({ i }: { i: Issue }) {
  const { p, run, open, close, busy } = usePanel()
  const [answer, setAnswer] = useState('')
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [acknowledged, setAcknowledged] = useState('')
  const changed = i.reviewChanges?.length ? JSON.stringify(i.reviewChanges) : ''
  const held = i.kind === 'exchange' ? new Set(i.deliveries) : null
  const questioning =
    held && new Set(p.messages.filter((m) => held.has(m.id) && m.kind === 'question').map((m) => m.task))
  const t = p.tasks.find((t) => t.id === i.task)
  const affected = p.tasks.filter((other) => t && other.deps.includes(t.id) && !done(other))
  const permission = i.kind === 'permission',
    overlap = i.kind === 'overlap',
    input = i.kind === 'input',
    question = i.kind === 'question'
  const title = i.closed
    ? 'Resolved'
    : permission
      ? 'Permission request'
      : overlap
        ? 'File conflict'
        : input || question
          ? 'Decision needed'
          : 'Review needed'
  function resolve(answer: string) {
    run(
      'resolve',
      {
        id: i.id,
        answer,
        answers,
        reviewChanges: i.reviewChanges,
        deliveries: held ? i.deliveries : undefined,
      },
      close,
    )
  }
  return (
    <>
      <Head
        icon={permission ? <ShieldQuestion size={19} /> : <Inbox size={18} />}
        title={title}
        detail={date(i.at)}
      />
      <div className="rd-body rd-issue">
        <div className="rd-inline rd-space">
          <OpenWorker id={i.worker} />
          {!i.closed && (
            <span className="rd-pill" data-status="blocked">
              Needs you
            </span>
          )}
        </div>
        <h3 className="rd-title">{i.title}</h3>
        {i.kind === 'review' && byId(p, i.worker) && <Checkout worker={byId(p, i.worker)!} />}
        {t && <AttemptHistory p={p} open={open} attempts={t.attempts} />}
        {!i.closed &&
          (i.kind === 'failed' || i.kind === 'interrupted' || i.kind === 'delivery') &&
          (t ? (
            <RecoveryOption task={t} />
          ) : (
            <RecoveryOption message={p.messages.find((m) => m.id === i.message)} />
          ))}
        {i.reason &&
          (permission ? <code className="rd-copy">{i.reason}</code> : <p className="rd-copy">{i.reason}</p>)}
        {(t || affected.length > 0) && (
          <div className="rd-stack rd-tight">
            <span className="rd-name">Affected work</span>
            {t && <TaskRow task={t} person />}
            {affected.map((v) => (
              <TaskRow key={v.id} task={v} person />
            ))}
          </div>
        )}
        {(i.deliveries ?? (i.message ? [i.message] : [])).map((id) => (
          <button key={id} className="rd-btn" onClick={() => open({ kind: 'message', id })}>
            Review message
            {i.deliveries?.length ? ' from ' + name(p, p.messages.find((m) => m.id === id)?.from) : ''}
            <ChevronRight size={14} />
          </button>
        ))}
        {i.recommendation && (
          <div className="rd-box rd-suggest">
            <span className="rd-name rd-inline">
              <Lightbulb size={16} />
              Recommendation
            </span>
            <p className="rd-copy">{i.recommendation}</p>
            {!i.closed && question && (
              <button
                className="rd-link"
                style={{ alignSelf: 'flex-start' }}
                onClick={() => setAnswer(i.recommendation!)}
              >
                Use recommendation
                <ArrowRight size={14} />
              </button>
            )}
          </div>
        )}
        {i.closed ? (
          <div className="rd-box rd-success">
            <Block label="Response" text={i.closed} />
          </div>
        ) : held ? (
          <div className="rd-stack" key={JSON.stringify(i.deliveries)}>
            {questioning && p.tasks.some((t) => questioning.has(t.id) && t.status === 'waiting') && (
              <>
                <p className="rd-copy">
                  Stopping this exchange interrupts work waiting for these answers. You can resume each
                  assignment separately.
                </p>
                {p.tasks
                  .filter((t) => questioning.has(t.id) && t.status === 'waiting')
                  .map((t) => (
                    <TaskRow key={t.id} task={t} person />
                  ))}
              </>
            )}
            <div className="rd-inline rd-wrap">
              <button className="rd-btn rd-fill" disabled={busy} onClick={() => resolve('Allow 6 more')}>
                Allow 6 more
              </button>
              <button className="rd-primary rd-fill" disabled={busy} onClick={() => resolve('Stop exchange')}>
                Stop exchange
              </button>
            </div>
          </div>
        ) : i.kind === 'review' ? (
          <div className="rd-stack">
            <div className="rd-box">
              <Rich text={i.result || ''} />
            </div>
            {changed && t && (
              <>
                <DecisionRequirements p={p} task={t} open={open} busy={busy} />
                <label className="rd-check">
                  <input
                    type="checkbox"
                    checked={acknowledged === changed}
                    onChange={(e) => setAcknowledged(e.target.checked ? changed : '')}
                  />
                  <span>I reviewed the changed decisions. This result still applies.</span>
                </label>
              </>
            )}
            <label className="rd-field">
              Request changes
              <textarea
                rows={2}
                placeholder="What should the agent revise?"
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
              />
            </label>
            <div className="rd-inline">
              <button
                className="rd-btn rd-fill"
                disabled={busy || !answer.trim()}
                onClick={() => run('resolve', { id: i.id, revise: true, answer }, close)}
              >
                Send back
              </button>
              <button
                className="rd-primary rd-fill"
                disabled={busy || (!!changed && acknowledged !== changed)}
                onClick={() => resolve('Accept result')}
              >
                Accept result
              </button>
            </div>
          </div>
        ) : i.kind === 'dependency' ? (
          <div className="rd-inline">
            <button className="rd-btn" disabled={busy} onClick={() => resolve('Cancel task')}>
              Cancel task
            </button>
            <button
              className="rd-primary"
              disabled={busy}
              onClick={() => resolve('Skip cancelled prerequisites')}
            >
              Skip cancelled prerequisites
            </button>
          </div>
        ) : question || input ? (
          <form
            className="rd-stack"
            onSubmit={submit(() => resolve(input ? Object.values(answers).join(' · ') : answer.trim()))}
          >
            {input ? (
              i.questions?.map((q, n) => (
                <div className="rd-stack rd-tight" key={q.id}>
                  <label className="rd-field">
                    {n ? q.question : q.header || 'Your answer'}
                    <textarea
                      required
                      rows={2}
                      value={answers[q.id] || ''}
                      onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
                    />
                  </label>
                  {q.options?.map((opt) => (
                    <button
                      key={opt.label}
                      type="button"
                      className="rd-row"
                      onClick={() => setAnswers({ ...answers, [q.id]: opt.label })}
                    >
                      <div className="rd-fill">
                        {opt.label}
                        <span className="rd-muted" style={{ display: 'block' }}>
                          {opt.description}
                        </span>
                      </div>
                      {answers[q.id] === opt.label && <Check size={15} />}
                    </button>
                  ))}
                </div>
              ))
            ) : (
              <label className="rd-field">
                Your decision
                <textarea
                  required
                  rows={2}
                  value={answer}
                  placeholder="Give direction or use the recommendation…"
                  onChange={(e) => setAnswer(e.target.value)}
                />
                <span className="rd-muted">
                  Sends to {name(p, i.worker)} and saves the decision in the brief.
                </span>
              </label>
            )}
            <button type="submit" className="rd-primary" disabled={busy || (!input && !answer.trim())}>
              <Send size={14} />
              Send and resume
            </button>
          </form>
        ) : (
          <div className="rd-inline rd-wrap">
            <button
              className="rd-btn rd-fill"
              disabled={busy}
              onClick={() => resolve(permission ? 'Decline' : overlap ? 'Proceed' : 'Dismiss')}
            >
              {permission ? 'Decline' : overlap ? 'Proceed anyway' : 'Dismiss'}
            </button>
            <button
              className="rd-primary rd-fill"
              disabled={busy}
              onClick={() => resolve(permission ? 'Allow once' : overlap ? 'Wait' : 'Resume')}
            >
              {permission ? 'Allow once' : overlap ? 'Wait for task' : 'Resume'}
            </button>
          </div>
        )}
      </div>
    </>
  )
}

function NoteEditor({
  note,
  text,
  worker,
  source,
  exit,
}: {
  note?: Note
  text: string
  worker?: string
  source?: string
  exit: () => void
}) {
  const { run, busy, p } = usePanel()
  const [confirm, setConfirm] = useState(false)
  const [expectedRevision] = useState(note?.decision ? (note.revision ?? 1) : undefined)
  const stale = note?.decision && expectedRevision !== (note.revision ?? 1)
  const references = note?.decision
    ? p.tasks.filter((t) => !done(t) && t.decisionRefs?.some((ref) => ref.id === note.id)).length
    : 0
  return (
    <form
      className="rd-stack rd-tight rd-box"
      onSubmit={submit((fields) =>
        run(
          'note',
          {
            id: note?.id,
            text: value(fields, 'text'),
            worker,
            source,
            expectedRevision,
            decision: fields.has('decision'),
          },
          exit,
        ),
      )}
    >
      <label className="rd-field">
        {note ? 'Edit ' + (note.decision ? 'decision' : 'finding') : 'Save to project brief'}
        <textarea
          required
          name="text"
          rows={3}
          defaultValue={text}
          autoFocus
          placeholder="Keep a concise, reusable finding…"
        />
      </label>
      {!note && (
        <label className="rd-check">
          <input type="checkbox" name="decision" />
          <span>Record as a decision that tasks can require</span>
        </label>
      )}
      {note?.decision && (
        <div className="rd-muted">
          {references
            ? references +
              (references === 1 ? ' open assignment uses' : ' open assignments use') +
              ' this decision. Changes hold future starts and require review of active results. '
            : ''}
          {confirm
            ? 'Withdrawal keeps previous versions and removes this decision from future prompts.'
            : 'Edits keep earlier versions.'}
        </div>
      )}
      {stale && (
        <span role="alert">This decision changed while you were editing. Reopen it to compare versions.</span>
      )}
      <div className="rd-inline rd-wrap">
        {note &&
          (confirm ? (
            <button
              type="button"
              className="rd-danger rd-mini"
              disabled={busy || stale}
              onClick={() => run('deleteNote', { id: note.id, expectedRevision }, exit)}
            >
              {note.decision ? 'Confirm withdrawal' : 'Confirm removal'}
            </button>
          ) : (
            <button
              type="button"
              className="rd-icon"
              onClick={() => setConfirm(true)}
              title={note.decision ? 'Withdraw decision' : 'Delete note'}
            >
              <Trash2 size={14} />
            </button>
          ))}
        <span className="rd-fill" />
        <button className="rd-btn rd-mini" type="button" onClick={exit}>
          Cancel
        </button>
        <button className="rd-primary rd-mini" disabled={busy || stale}>
          Save
        </button>
      </div>
    </form>
  )
}
function Brief() {
  const { p, panel, run, open, busy } = usePanel()
  const [edit, setEdit] = useState(!Object.values(p.brief).some(Boolean))
  const [note, setNote] = useState('')
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    anchor.current?.scrollIntoView({ block: 'center' })
  }, [panel.id])
  return (
    <>
      <Head icon={<BookOpenText size={19} />} title="Project brief" detail={p.name} />
      <div className="rd-body">
        <div className="rd-inline rd-space">
          <h3 className="rd-title">Shared context</h3>
          {!edit && (
            <button className="rd-btn rd-mini" onClick={() => setEdit(true)}>
              <Pencil size={13} />
              Edit
            </button>
          )}
        </div>
        <p className="rd-muted">
          Each assignment includes the brief and recent decisions. Save focused findings to keep context
          useful.
        </p>
        {edit ? (
          <form
            className="rd-stack"
            onSubmit={submit((data) => run('brief', Object.fromEntries(data), () => setEdit(false)))}
          >
            <label className="rd-field">
              Goals
              <textarea
                name="goals"
                rows={3}
                defaultValue={p.brief.goals}
                placeholder="What should this project deliver?"
              />
            </label>
            <label className="rd-field">
              Constraints
              <textarea
                name="constraints"
                rows={3}
                defaultValue={p.brief.constraints}
                placeholder="When should agents ask for a decision?"
              />
            </label>
            <label className="rd-field">
              Conventions
              <textarea
                name="conventions"
                rows={3}
                defaultValue={p.brief.conventions}
                placeholder="Standards for implementation and testing"
              />
            </label>
            <div className="rd-inline">
              <button type="button" className="rd-btn" onClick={() => setEdit(false)}>
                Cancel
              </button>
              <button className="rd-primary rd-fill" disabled={busy}>
                Save brief
              </button>
            </div>
          </form>
        ) : (
          <div className="rd-stack">
            <Block label="Goals" text={p.brief.goals || 'No goals yet.'} />
            <Block label="Constraints" text={p.brief.constraints || 'No constraints yet.'} />
            <Block label="Conventions" text={p.brief.conventions || 'No conventions yet.'} />
          </div>
        )}
        <div className="rd-divider" />
        <div className="rd-inline rd-space">
          <h3 className="rd-title">Decisions &amp; findings</h3>
          <button className="rd-icon" title="Add finding" onClick={() => setNote('new')}>
            <CirclePlus size={18} />
          </button>
        </div>
        {note === 'new' && <NoteEditor text="" exit={() => setNote('')} />}
        {!p.notes.length && note !== 'new' && (
          <p className="rd-muted">Bookmark a thread response or add a finding here.</p>
        )}
        {p.notes.map((n) =>
          note === n.id ? (
            <NoteEditor note={n} key={n.id} text={n.text} exit={() => setNote('')} />
          ) : (
            <div
              key={n.id}
              ref={n.id === panel.id ? anchor : null}
              className={'rd-box ' + (n.id === panel.id ? 'rd-suggest' : 'rd-outline')}
            >
              <div className="rd-inline">
                <span className="rd-pill">
                  {n.decision
                    ? (n.withdrawn ? 'Withdrawn' : 'Decision') + ' · v' + (n.revision ?? 1)
                    : 'Finding'}
                </span>
                <span className="rd-muted rd-fill">{date(n.updatedAt ?? n.at)}</span>
                {!n.withdrawn && (
                  <button className="rd-icon" title="Edit note" onClick={() => setNote(n.id)}>
                    <Pencil size={14} />
                  </button>
                )}
              </div>
              {n.withdrawn ? (
                <p className="rd-muted">
                  Removed from the shared brief. Earlier versions remain available for review.
                </p>
              ) : (
                <p className="rd-copy">{n.text}</p>
              )}
              {n.decision && <DecisionHistory p={p} note={n} open={open} />}
              {n.sources?.length
                ? n.sources.map(({ worker, issue }) => (
                    <button
                      className="rd-link"
                      key={issue}
                      onClick={() => open({ kind: 'issue', id: issue })}
                    >
                      <Avatar skin={byId(p, worker)?.skin} size={18} />
                      {name(p, worker)} · View source
                      <ExternalLink size={12} />
                    </button>
                  ))
                : !!n.worker && (
                    <button
                      className="rd-link"
                      style={{ alignSelf: 'flex-start' }}
                      onClick={() =>
                        open(
                          n.issue
                            ? { kind: 'issue', id: n.issue }
                            : { kind: 'thread', id: n.worker, source: n.source },
                        )
                      }
                    >
                      <Avatar skin={byId(p, n.worker)?.skin} size={18} />
                      {name(p, n.worker)} · View source
                      <ExternalLink size={12} />
                    </button>
                  )}
            </div>
          ),
        )}
      </div>
    </>
  )
}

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
            <p>{e.text}</p>
            {e.detail && (
              <details className="rd-output" open={selected === e}>
                <summary>Details</summary>
                <code className="rd-copy">{e.detail}</code>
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
  const [confirm, setConfirm] = useState(false)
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
            <button className="rd-btn rd-mini" onClick={() => setConfirm(false)}>
              Keep
            </button>
            <button
              className="rd-danger rd-mini"
              disabled={busy}
              onClick={() => run('cancel', { id: task.id, queuedOnly: true, worker: task.worker })}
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
            <button className="rd-link rd-warn" disabled={busy} onClick={() => setConfirm(true)}>
              Cancel
            </button>
          </>
        )}
      </div>
    </div>
  )
}
function Thread({ w }: { w: Worker }) {
  const { p, panel, open, run, busy, foreground } = usePanel()
  const tabs = ['Chat', 'Tasks', 'Messages', 'Activity']
  const [tab, setTab] = useState(tabs.find((v) => v.toLowerCase() === panel.tab?.toLowerCase()) || 'Chat')
  const { text, setText, temporary } = useLocalText(draftKey(p.id, w.id))
  const mode = useLocalText('relay:composeMode:' + p.id + ':' + w.id)
  const queueNext = mode.text === 'queue'
  const modSend = useLocalText('relay:send').text === 'mod'
  const [menu, setMenu] = useState(false)
  const [saving, setSaving] = useState('')
  const [confirmArchive, setConfirmArchive] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const focus = useRef<HTMLDivElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const pinned = useRef(!panel.source)
  const tasks = p.tasks.filter((t) => t.worker === w.id)
  const queued = tasks.filter((t) => t.status === 'queued')
  const issue = priorityIssue(p.issues.filter((i) => i.worker === w.id))
  const current = currentTask(p, w)
  const teammate = p.messages.find(
    (m) => m.from === w.id && m.kind === 'question' && m.state !== 'acted' && !m.dismissed,
  )
  const running = !!w.run || !!(p.demo && current && active(current))
  const inbox = p.messages.filter((m) => m.to === w.id || m.from === w.id)
  const byMessage = new Map(inbox.map((m) => [m.id, m]))
  const chatIds = new Set(w.chat.map((c) => c.id))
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
  const transitioning = !!w.run && (!w.run.turn || w.run.checking || w.run.finishing || !!w.run.stop)
  const unavailable = !queueNext && (muted || transitioning)
  const waitingOn = w.run?.stop
    ? 'Stopping…'
    : w.run?.checking
      ? 'Checking code…'
      : w.run?.finishing
        ? 'Recording results…'
        : 'Connecting…'
  const last = chat.at(-1)
  useEffect(() => {
    if (queueNext && !running && !text) mode.setText('')
  }, [queueNext, running, text])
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
    if (tab === 'Chat' && area.current && pinned.current) area.current.scrollTop = area.current.scrollHeight
  }, [last?.text, chat.length, tab, foreground])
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
    if (!menu) return
    function hide(e: PointerEvent) {
      if (!popover.current?.contains(e.target as Node)) setMenu(false)
    }
    document.addEventListener('pointerdown', hide)
    return () => document.removeEventListener('pointerdown', hide)
  }, [menu])
  const send = () => {
    if (busy || !text.trim() || unavailable) return
    // Sending from idle must create an assignment even if another turn starts
    // between rendering and submission. Only an explicit steer targets a turn.
    const action = running && !queueNext ? 'chat' : 'task'
    const data = queueNext
      ? { worker: w.id, title: text, next: true }
      : running
        ? { worker: w.id, text, expectedTurnId: w.run?.turn }
        : { worker: w.id, title: text }
    run(action, data, () => {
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
        detail={w.role}
        actions={
          <div className="rd-menu" ref={popover}>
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
      <div className="rd-tabs rd-thread-tabs">
        {tabs.map((item) => (
          <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>
            {item}
          </button>
        ))}
      </div>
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
      {tab === 'Chat' && current && (
        <div className="rd-strip rd-stack rd-current">
          <TaskRow task={current} />
          <Delegation compact task={current} />
        </div>
      )}
      <div
        className="rd-body"
        ref={area}
        onScroll={(e) => {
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
            {!chat.length && !running && (
              <div className="rd-empty">
                <Avatar skin={w.skin} size={52} />
                <h3>Ready for an assignment</h3>
                <p className="rd-muted">
                  Send {w.name} a goal below, or create a task to specify context and prerequisites.
                </p>
              </div>
            )}
            {chat.map((c) => {
              const user = c.role === 'user',
                peer = c.role === 'peer'
              const source = panel.source === c.id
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
                    className="rd-outgoing"
                    title={m.text}
                    onClick={() => open({ kind: 'message', id: m.id })}
                  >
                    <Send size={13} />
                    <span>
                      {kinds[m.kind]} to {name(p, m.to)}
                    </span>
                    <span className="rd-ellipsis rd-fill">{m.text}</span>
                    <ChevronRight size={13} />
                  </button>
                )
              if (m)
                return (
                  <button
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
                      <span className="rd-preview">{m.text}</span>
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
                  className={'rd-chat ' + (source ? 'rd-highlight' : '')}
                  ref={source ? focus : null}
                  key={c.id}
                >
                  <div className="rd-inline">
                    {!user && <Avatar skin={w.skin} size={22} />}
                    <span className="rd-name">{user ? 'You' : peer ? 'Incoming message' : w.name}</span>
                    <span className="rd-muted rd-fill" title={date(c.at)}>
                      {time(c.at)}
                    </span>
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
                  {user ? <div className="rd-chat-user rd-copy">{c.text}</div> : <Rich text={c.text} />}
                  {saving === c.id && (
                    <NoteEditor text={c.text} worker={w.id} source={c.id} exit={() => setSaving('')} />
                  )}
                </div>
              )
            })}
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
          {(running || queueNext || !!queued.length) && (
            <div className="rd-inline rd-wrap rd-send-options">
              {(running || queueNext) && (
                <div className="rd-inline rd-send-mode" role="group" aria-label="Send as">
                  <button
                    aria-pressed={!queueNext}
                    title={running ? 'Change direction during the current turn' : 'Add an assignment'}
                    onClick={() => {
                      mode.setText('')
                      composer.current?.focus()
                    }}
                  >
                    <Send size={13} />
                    {running ? 'Steer now' : 'Assign'}
                  </button>
                  <button
                    aria-pressed={queueNext}
                    title="Start a separate task at the front of this queue"
                    onClick={() => {
                      mode.setText('queue')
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
                  (queueNext ? 'Queue next' : running ? 'Steer now' : 'Send') +
                  (modSend ? ' (⌘ / Ctrl + Enter)' : ' (Enter)')
                }
                aria-label="Send"
                disabled={!text.trim() || busy || unavailable}
              >
                {queueNext ? <ListPlus size={18} /> : <ArrowUp size={18} />}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

function Content() {
  const { p, panel } = usePanel()
  const w = byId(p, panel.id)
  const m = p.messages.find((x) => x.id === panel.id)
  const i = p.issues.find((x) => x.id === panel.id)
  switch (panel.kind) {
    case 'thread':
      return w ? <Thread w={w} /> : <Missing />
    case 'task':
      return <TaskPanel />
    case 'worker':
      return <WorkerForm />
    case 'message':
      return m ? <MessageDetail m={m} /> : panel.id ? <Missing /> : <ComposeMessage />
    case 'issue':
      return i ? <IssueDetail i={i} /> : <Missing />
    case 'brief':
      return <Brief />
    default:
      return <Missing />
  }
}
function DetailView(props: DetailProps) {
  const { panel, act } = props
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const drawer = panel.kind === 'thread' || panel.kind === 'brief'
  const run: Scope['run'] = async (type, data, done) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    try {
      const result = await act(type, data)
      if (typeof data?.worker === 'string') {
        const sent =
          type === 'chat' ? data.text : type === 'task' && panel.kind === 'thread' ? data.title : null
        if (typeof sent === 'string') clearSentDraft(props.p.id, data.worker, sent)
      }
      if (type === 'task' && panel.reviewDraft?.key.startsWith('relay:review:')) {
        try {
          sessionStorage.removeItem(panel.reviewDraft.key)
        } catch {
          // A browser storage restriction does not affect the saved task.
        }
      }
      if (live.current) done?.(result)
    } catch {
      /* The app presents API errors in a toast. */
    } finally {
      lock.current = false
      if (live.current) setBusy(false)
    }
  }
  return (
    <Context.Provider value={{ ...props, busy, run }}>
      <div className={'rd ' + (drawer ? 'rd-drawer' : 'rd-modal')}>
        <Content />
      </div>
    </Context.Provider>
  )
}
export function Details(props: DetailProps) {
  const { panel, p } = props
  return (
    <DetailView
      key={[
        p.id,
        panel.kind,
        panel.id,
        panel.worker,
        panel.source,
        panel.tab,
        panel.task,
        panel.file,
        panel.contextDraft,
        panel.reviewDraft?.key,
        panel.reviewDraft?.context,
      ].join('|')}
      {...props}
    />
  )
}
