import { WorkspacePrompt, WorkspaceControls } from './WorkspacePrompt'
import { useLocalText } from './localDrafts'
import { Activity, useId, useLayoutEffect, useRef, useState } from 'react'
import { matchesDefaults, projectDefaults } from '../server/project-defaults.mjs'
import { roleModelChoices } from '../server/turn-settings.mjs'
import {
  Boxes,
  Check,
  FolderCog,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  Pipette,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react'
import { ProjectAlerts } from './notifications/ProjectAlerts'
import { useAlertSettings } from './notifications/settings'
import { codexStatus } from './codexStatus'
import { loginChange } from './work/loginChange.mjs'
import { ConnectionRecovery, connectionState, reviewHelp } from './ConnectionRecovery'
import { ClaudeProfiles } from './ClaudeProfiles'
import { AccountOrder } from './AccountOrder'
import { RoleEffortPolicy } from './RoleEffortPolicy'
import { WorkspacePalettes } from './WorkspacePalettes'
import { WorkspaceMode } from './WorkspaceMode'
import { WorkspaceLayouts } from './workspaceLayouts'
import { validAccent } from './customAccent'
import type { LayoutControls } from './workspaceLayoutsStore'
import type { Account, DetailProps, Snapshot } from './types'
import './account-settings.css'
import './workspaceAccent.css'
import {
  bindings,
  chord,
  colors,
  commands,
  defaults,
  displayKey,
  isMac,
  readingSizes,
  shortcut,
  validReadingSize,
  type Command,
  type Hue,
  type WorkspacePrefs,
} from './preferences'

const tabs = [
  ['project', 'Project', FolderCog],
  ['workspace', 'Workspace', Palette],
  ['keys', 'Shortcuts', Keyboard],
  ['account', 'Connection', Boxes],
] as const
type Section = (typeof tabs)[number][0]
function Switch({
  title,
  detail,
  value,
  change,
  disabled,
}: {
  disabled?: boolean
  title: string
  detail?: string
  value: boolean
  change: (next: boolean) => void
}) {
  const description = useId()
  return (
    <label className="pref-row">
      <div>
        {title}
        {detail && <small id={description}>{detail}</small>}
      </div>
      <input
        type="checkbox"
        role="switch"
        disabled={disabled}
        aria-label={title}
        aria-describedby={detail ? description : undefined}
        checked={value}
        onChange={(e) => change(e.target.checked)}
      />
    </label>
  )
}

function AccountRoster({ accounts }: { accounts: Account[] }) {
  return (
    <>
      <ul className="pref-accounts" aria-label="Codex accounts">
        {accounts.map((account, index) => {
          const status = connectionState(account)
          const dot = status === 'Online' ? 'working' : status === 'Offline' ? 'waiting' : 'blocked'
          return (
            <li className="pref-row" key={account.id + ':' + index}>
              <div>
                <strong>
                  <bdi>{account.name}</bdi>
                </strong>
                <small>
                  {account.provider === 'codex' ? 'Codex' : account.provider}
                  {account.defaultModel && (
                    <>
                      {' '}
                      · {status === 'Online' ? 'Default model' : 'Last known default'} ·{' '}
                      <bdi>{account.defaultModel}</bdi>
                    </>
                  )}
                </small>
                {account.accountChanged === true && (
                  <small>{account.loginReview !== undefined ? reviewHelp(account) : loginChange.help}</small>
                )}
              </div>
              <span className="pref-account-status">
                <i className={'dot ' + dot} aria-hidden="true" />
                {status}
              </span>
            </li>
          )
        })}
      </ul>
      <p>
        Refresh all retries offline connections and checks sign-in and models. Queued work may resume.
        {accounts.some((account) => connectionState(account) === 'Signed out or unconfirmed') &&
          ' A failed check can also hide sign-in status.'}
      </p>
      <p>Choose an account in Find Codex threads. Each imported thread stays on its original account.</p>
    </>
  )
}

function NotificationSettings({ projects }: { projects: Snapshot['projects'] }) {
  const { permission, enabled, hidden, important, muted, pending, notice, change } = useAlertSettings()
  const denied = permission === 'denied'
  return (
    <>
      <h4>Notifications</h4>
      {permission === 'unsupported' ? (
        <p>Browser notifications are unavailable here. The Inbox still collects decisions.</p>
      ) : (
        <>
          <Switch
            title="Notify me when a live project needs input"
            detail={
              (important ? 'Selected issues' : 'All new issues') +
              ' by default while Relay is open. Your Inbox, badges and schedules stay unchanged.'
            }
            value={enabled}
            disabled={pending || (denied && !enabled)}
            change={(next) => change('enabled', next)}
          />
          {muted ? (
            <p role="alert">
              Could not save notification settings. This tab is muted. Check your other tabs.
            </p>
          ) : denied ? (
            <p role="status">Notifications are blocked in your browser’s site settings.</p>
          ) : (
            notice && <p role="status">{notice}</p>
          )}
          <Switch
            title="Only blockers and decisions"
            detail="Permissions, questions, plans, changed decisions, limits, checks, conflicts, failures and interruptions. Result reviews alert only if other tasks depend on them."
            value={important}
            change={(next) => change('important', next)}
          />
          <Switch
            title="Hide details"
            detail="Use generic text on the desktop and lock screen."
            value={hidden}
            change={(next) => change('hidden', next)}
          />
          <ProjectAlerts
            projects={projects}
            enabled={enabled && permission === 'granted'}
            important={important}
          />
        </>
      )}
    </>
  )
}

function Swatches({ value, change }: { value?: Hue; change: (next: Hue) => void }) {
  return (
    <div className="swatches">
      {(Object.keys(colors) as Hue[]).map((k) => (
        <button
          type="button"
          key={k}
          title={k}
          aria-label={k}
          aria-pressed={k === value}
          className={k === value ? 'picked' : ''}
          style={{ background: colors[k][0], color: colors[k][0] }}
          onClick={() => change(k)}
        >
          {k === value && <Check size={14} color="white" />}
        </button>
      ))}
    </div>
  )
}

function WorkspaceAccent({ ui }: { ui: WorkspacePrefs }) {
  const { prefs, update } = ui
  const custom = prefs.customAccent
  const color = custom ?? colors[prefs.color][0]
  const [open, show] = useState(!!custom)
  const [partial, edit] = useState<string>()
  const hint = useId()
  function choose(value: string) {
    const hex = value.startsWith('#') ? value : '#' + value
    if (!validAccent(hex)) return edit(value)
    edit(undefined)
    update({ customAccent: hex.toLowerCase() })
  }
  return (
    <div className="pref-row workspace-accent">
      <div>Accent color</div>
      <div className="accent-options">
        <Swatches
          value={custom ? undefined : prefs.color}
          change={(color) => {
            update({ color, accentOverride: true, customAccent: undefined })
            show(false)
          }}
        />
        <button
          type="button"
          className="btn accent-custom"
          aria-label="Custom accent"
          aria-description={custom && 'Current accent ' + custom}
          aria-expanded={open}
          data-active={!!custom}
          onClick={() => show(!open)}
        >
          {custom ? <i style={{ background: custom }} /> : <Pipette size={14} aria-hidden />}
          Custom
        </button>
      </div>
      {open && (
        <div className="accent-editor">
          <div className="accent-inputs">
            <input
              type="color"
              aria-label="Pick accent color"
              value={color}
              onChange={(event) => choose(event.target.value)}
            />
            <input
              type="text"
              aria-label="Accent hex code"
              autoComplete="off"
              spellCheck={false}
              aria-describedby={hint}
              aria-invalid={partial !== undefined}
              value={partial ?? color}
              onChange={(event) => choose(event.target.value)}
              onBlur={() => edit(undefined)}
              onKeyDown={(event) => {
                if (partial !== undefined && event.key === 'Escape' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  edit(undefined)
                }
              }}
            />
          </div>
          <div className="accent-preview" role="group" aria-label="Accent preview">
            <span>Selected</span>
            <span>Primary</span>
          </div>
          <small id={hint}>
            {partial !== undefined
              ? 'Enter six hex digits, like #197A64.'
              : 'Tones adjust for readability in light and dark themes.'}
          </small>
        </div>
      )}
    </div>
  )
}

function KeyEditor({ ui }: { ui: WorkspacePrefs }) {
  const [editing, setEditing] = useState<Command>()
  const [error, setError] = useState('')
  const { prefs, update } = ui
  function record(key: Command, binding: string) {
    if (binding) {
      const conflict = commands.find((other) => other !== key && shortcut(prefs, other) === binding)
      if (conflict) {
        setError('Already assigned to “' + bindings[conflict][0] + '”. Clear that shortcut first.')
        return
      }
      if (
        [
          'mod+w',
          'mod+q',
          'mod+t',
          'mod+n',
          'mod+r',
          'mod+p',
          'mod+c',
          'mod+x',
          'mod+v',
          'mod+z',
          'mod+a',
          'mod+f',
          'mod+l',
          'mod+s',
          'mod+shift+w',
          'mod+shift+n',
          'mod+shift+t',
        ].includes(binding)
      ) {
        setError('Your browser uses this shortcut. Pick a different combination.')
        return
      }
    }
    update({ keys: { ...prefs.keys, [key]: binding } })
    setEditing(undefined)
    setError('')
  }
  return (
    <div className="pref-content">
      <div className="pref-title">
        <h2>Keyboard shortcuts</h2>
        <button
          className="link"
          onClick={() => {
            update({ keys: {} })
            setEditing(undefined)
            setError('')
          }}
        >
          <RotateCcw size={13} />
          Reset all
        </button>
      </div>
      <p>
        Click a shortcut and press {isMac ? '⌘' : 'Ctrl'} with a letter or number. Add Shift for more
        combinations. Press Escape to cancel.
      </p>
      {commands.map((key) => (
        <div className="key-row" key={key}>
          <div className="pref-row">
            <div>{bindings[key][0]}</div>
            <button
              className={'key-field ' + (editing === key ? 'recording' : '')}
              aria-label={'Change shortcut for ' + bindings[key][0]}
              onClick={() => {
                setEditing(key)
                setError('')
              }}
              onBlur={() => {
                setEditing(undefined)
                setError('')
              }}
              onKeyDown={(e) => {
                if (editing !== key || e.key === 'Tab') return
                e.stopPropagation()
                e.preventDefault()
                if (e.key === 'Escape') {
                  setEditing(undefined)
                  setError('')
                  return
                }
                if (['Shift', 'Meta', 'Alt', 'Control'].includes(e.key)) return
                const combo = chord(e.nativeEvent)
                if (!combo || !/^[a-z0-9,]$/.test(combo.split('+').at(-1)!)) {
                  setError('Include ' + (isMac ? '⌘' : 'Ctrl') + ' and a letter or number.')
                  return
                }
                record(key, combo)
              }}
            >
              {editing === key ? 'Press keys…' : displayKey(shortcut(prefs, key)) || 'Set shortcut'}
            </button>
            <button
              className="icon-btn"
              disabled={!shortcut(prefs, key)}
              title={'Clear shortcut for ' + bindings[key][0]}
              onClick={() => record(key, '')}
            >
              <X size={13} />
            </button>
          </div>
          {error && editing === key && <small className="key-error">{error}</small>}
        </div>
      ))}
    </div>
  )
}
function ReadingSizes({ ui }: { ui: WorkspacePrefs }) {
  const help = useId()
  return (
    <>
      {(['chat', 'code'] as const).map((kind) => {
        const key = kind === 'chat' ? 'chatTextSize' : 'codeTextSize'
        const label = kind === 'chat' ? 'Chat text size' : 'Code text size'
        return (
          <label key={kind} className="pref-row">
            <div>
              {label}
              {kind === 'code' && <small id={help}>Files, Git diffs and chat code</small>}
            </div>
            <select
              aria-label={label}
              aria-describedby={kind === 'code' ? help : undefined}
              value={ui.prefs[key]}
              onChange={(event) => {
                const size = event.currentTarget.value
                if (validReadingSize(size)) ui.update({ [key]: size })
              }}
            >
              {Object.entries(readingSizes).map(([value, size]) => (
                <option key={value} value={value}>
                  {size.label}
                  {size[kind] && ' · ' + size[kind]}
                </option>
              ))}
            </select>
          </label>
        )
      })}
      <div className="reading-preview" role="group" aria-label="Text size preview">
        <span>Check the retry limit.</span>
        <code>const retries = 3</code>
      </div>
    </>
  )
}

function Appearance({
  ui,
  close,
  layoutPrompt,
  canHideDemo,
  workspace,
  keepSettings,
  focusLayouts,
  onLayoutDraft,
}: {
  ui: WorkspacePrefs
  layoutPrompt?: { text: string }
  close: () => void
  canHideDemo: boolean
  workspace?: LayoutControls
  keepSettings: boolean
  focusLayouts: boolean
  onLayoutDraft: (dirty: boolean) => void
}) {
  const { prefs, update } = ui
  const followUps = useLocalText('relay:follow-ups:v1')
  const choices: [typeof prefs.theme, string, LucideIcon][] = [
    ['light', 'Light', Sun],
    ['dark', 'Dark', Moon],
    ['system', 'System', Monitor],
  ]
  return (
    <div className="pref-content">
      <h2>Workspace</h2>
      <p>Preview a custom design or adjust settings on this device.</p>
      <WorkspacePrompt ui={ui} close={close} prompt={layoutPrompt} />
      <WorkspaceControls ui={ui} feed={workspace?.feed} />
      <WorkspaceMode ui={ui} />
      {workspace && (
        <WorkspaceLayouts
          prefs={prefs}
          workspace={workspace}
          keepSettings={keepSettings}
          focusLayouts={focusLayouts}
          onDraftChange={onLayoutDraft}
        />
      )}
      <h4>Appearance</h4>
      <div className="theme-options">
        {choices.map(([v, title, Icon]) => (
          <button key={v} onClick={() => update({ theme: v })} aria-pressed={v === prefs.theme}>
            <Icon size={16} />
            {title}
          </button>
        ))}
      </div>
      <WorkspacePalettes ui={ui} />
      <WorkspaceAccent ui={ui} />
      <ReadingSizes ui={ui} />
      <label className="pref-row">
        <div>Office backdrop</div>
        <select value={prefs.room} onChange={(e) => update({ room: e.target.value as typeof prefs.room })}>
          <option value="auto">Match theme</option>
          <option value="day">Daylight</option>
          <option value="night">Evening</option>
          <option value="plain">Minimal grid</option>
        </select>
      </label>
      <label className="pref-row">
        <div>Agent labels</div>
        <select
          value={prefs.labels}
          onChange={(e) => update({ labels: e.target.value as typeof prefs.labels })}
        >
          <option value="task">Assignment</option>
          <option value="role">Role</option>
          <option value="both">Role and task</option>
        </select>
      </label>
      <Switch
        title="Compact spacing"
        value={prefs.density === 'compact'}
        change={(on) => update({ density: on ? 'compact' : 'comfortable' })}
      />
      <Switch title="Animate new activity" value={prefs.motion} change={(motion) => update({ motion })} />
      <h4>Navigation and chat</h4>
      <Switch
        title="Suggest follow-ups"
        detail="Show a local suggestion after a completed reply. Press Tab to edit it."
        value={followUps.text !== 'off'}
        change={(on) => followUps.setText(on ? '' : 'off')}
      />
      <label className="pref-row">
        <div>On startup</div>
        <select value={prefs.start} onChange={(e) => update({ start: e.target.value as typeof prefs.start })}>
          <option value="last">Last project view</option>
          <option value="office">Office</option>
          <option value="map">Map</option>
          <option value="list">Agent list</option>
          <option value="overview">Overview</option>
          <option value="inbox">Inbox</option>
        </select>
      </label>
      {prefs.start === 'last' && (
        <Switch
          title="Reopen chats on reload"
          detail="Restore the open repository chat or split pair in this tab. No work starts."
          value={prefs.reopenChat}
          change={(reopenChat) => update({ reopenChat })}
        />
      )}
      <label className="pref-row">
        <div>Sort agents by</div>
        <select value={prefs.sort} onChange={(e) => update({ sort: e.target.value as typeof prefs.sort })}>
          <option value="manual">Manual order</option>
          <option value="recent">Recent activity</option>
          <option value="name">Name</option>
          <option value="status">Needs you first</option>
        </select>
      </label>
      <label className="pref-row">
        <div>Send messages with</div>
        <select value={prefs.send} onChange={(e) => update({ send: e.target.value as typeof prefs.send })}>
          <option value="enter">Enter</option>
          <option value="mod">{isMac ? '⌘' : 'Ctrl'} + Enter</option>
        </select>
      </label>
      <Switch
        title="Dock conversations"
        detail="Keep chat and the project brief beside your work on wider screens."
        value={prefs.dock}
        change={(dock) => update({ dock })}
      />
      {prefs.dock && (
        <label className="pref-row">
          <div>Chat and brief side</div>
          <select
            value={prefs.chatSide}
            onChange={(e) => update({ chatSide: e.target.value === 'left' ? 'left' : 'right' })}
          >
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
        </label>
      )}
      {canHideDemo && (
        <Switch
          title="Show demo in sidebar"
          value={prefs.showDemo}
          change={(showDemo) => update({ showDemo })}
        />
      )}
      <button
        className="btn pref-reset"
        onClick={() =>
          update({
            ...defaults,
            savedViews: prefs.savedViews,
            keys: prefs.keys,
            projectViews: prefs.projectViews,
            sidebarWidth: undefined,
            chatWidth: undefined,
            feed: prefs.feed,
            sidebar: prefs.sidebar,
          })
        }
      >
        <RotateCcw size={14} />
        Reset workspace preferences
      </button>
    </div>
  )
}
export function PreferencesPanel({
  p,
  panel,
  act,
  s,
  close,
  ui,
  workspace,
  initial,
  originalName,
  snapshot,
  open,
  openProjectThread,
}: DetailProps & {
  s: Snapshot
  ui: WorkspacePrefs
  workspace?: LayoutControls
  initial?: string
  originalName: string
  openProjectThread?: (projectId: string, workerId: string, keepSettings?: boolean) => void
}) {
  const requested = initial === 'layouts' ? 'workspace' : tabs.find((x) => x[0] === initial)?.[0]
  const [section, setSection] = useState<Section>(requested ?? 'project')
  const nav = useRef<HTMLDivElement>(null)
  const request = useRef(panel)
  useLayoutEffect(() => {
    // A Quick search command can target the already open Settings frame.
    // Switch only on a new request. Ordinary edits keep their tab and focus.
    if (request.current === panel) return
    request.current = panel
    if (requested && requested !== section) {
      setSection(requested)
      nav.current?.querySelector<HTMLButtonElement>('[data-section="' + requested + '"]')?.focus()
    }
  }, [panel, requested, section])
  const { prefs, view } = ui
  const stored = prefs.projectViews[p.id] || {}
  const [claudeOpen, setClaudeOpen] = useState(false)
  const [orderOpen, editOrder] = useState(false)
  const [layoutDraft, setLayoutDraft] = useState(false)
  const [initialView] = useState(stored)
  const [baseline, setBaseline] = useState(() => projectDefaults(p))
  const [group, setGroup] = useState(stored.group ?? '')
  const list = useId()
  const groups = new Set(s.projects.map((project) => prefs.projectViews[project.id]?.group).filter(Boolean))
  const [label, setLabel] = useState(stored.label || '')
  const [color, setColor] = useState(stored.color)
  const [pinned, setPinned] = useState(!!stored.pin)
  const [limit, setLimit] = useState(String(p.workerLimit ?? 0))
  const [model, setModel] = useState(p.model || '')
  const [effort, setEffort] = useState(p.effort || '')
  const [effortPolicy, setEffortPolicy] = useState(p.effortPolicy ?? 'off')
  const [leadModel, setLeadModel] = useState(baseline.leadModel ?? '')
  const [workerModel, setWorkerModel] = useState(baseline.workerModel ?? '')
  const [isolated, setIsolated] = useState(!!p.isolated)
  const [review, setReview] = useState(!!p.defaultReview)
  const [pending, setPending] = useState(false)
  const [reset, setReset] = useState(false)
  const accounts = snapshot?.accounts ?? s.accounts ?? []
  const subagentAccounts = (snapshot ?? s).subagentAccounts ?? []
  const multiple = accounts.some((a) => a.id !== 'default')
  const primary =
    !multiple && accounts.length
      ? { ...s, ...accounts[0], signedIn: accounts[0].signedIn, accountChanged: accounts[0].accountChanged }
      : s
  const [checked, setChecked] = useState(false)
  const projects = snapshot?.projects ?? s.projects
  const disconnected = projects.some((project) => project.activityStale)
  const primaryStatus = connectionState(primary)
  const needsReview =
    !multiple && primary.accountChanged && (accounts.length ? accounts[0] : s).loginReview !== undefined
  const connectionHelp = multiple
    ? `${accounts.filter((a) => connectionState(a) === 'Online').length} of ${accounts.length} online`
    : needsReview
      ? reviewHelp(primary)
      : primaryStatus === 'Unknown'
        ? 'Codex status unknown. Reconnect to check again.'
        : primaryStatus === 'Signed out or unconfirmed'
          ? (checked ? 'Still signed out or unconfirmed. ' : 'Signed out or unconfirmed. ') +
            'Run codex login in the original Codex home if needed, then reconnect.'
          : codexStatus(primary).help
  const selected = s.models?.find((m) => m.id === (model || s.defaultModel))
  const workers = p.workers.filter((w) => !w.archived)
  const lead = workers.find((w) => w.lead)
  const slots = Math.max(0, Number(limit) - workers.length)
  const current = { workerLimit: Number(limit), model, effort, isolated, defaultReview: review }
  const changedPolicy = !p.demo && effortPolicy !== (baseline.effortPolicy ?? 'off')
  const managed = !p.demo && effortPolicy !== 'off'
  const choices = managed ? roleModelChoices(s) : []
  const roleChanges = {
    ...(managed && leadModel !== (baseline.leadModel ?? '') && { leadModel }),
    ...(managed && workerModel !== (baseline.workerModel ?? '') && { workerModel }),
  }
  const missingRole = Object.values(roleChanges).some((id) => id && !choices.includes(id))
  const changedDefaults =
    changedPolicy ||
    Object.keys(roleChanges).length > 0 ||
    Object.entries(current).some(([key, value]) => baseline[key as keyof typeof baseline] !== value)
  const stale = !matchesDefaults(p, baseline)
  const missingCatalog =
    missingRole || ((model !== baseline.model || effort !== baseline.effort) && !s.models?.length)
  const orderButton = useRef<HTMLButtonElement>(null)
  const projectContent = useRef<HTMLDivElement>(null)
  const lastControl = useRef<HTMLElement | null>(null)
  const restore = useRef(false)
  useLayoutEffect(() => {
    const content = projectContent.current
    if (!content) return
    if (restore.current) {
      restore.current = false
      const target = lastControl.current?.isConnected ? lastControl.current : content.querySelector('input')
      target?.focus({ preventScroll: true })
    }
    const focused = document.activeElement
    if (focused && content.contains(focused)) focused.scrollIntoView({ block: 'nearest' })
  }, [stale, missingCatalog])
  const returning = useRef(false)
  useLayoutEffect(() => {
    if (returning.current && !orderOpen) orderButton.current?.focus()
    returning.current = orderOpen
  }, [orderOpen])
  function reloadDefaults() {
    restore.current = true
    const saved = projectDefaults(p)
    setLimit(String(saved.workerLimit))
    setModel(saved.model)
    setEffort(saved.effort)
    setEffortPolicy(saved.effortPolicy ?? 'off')
    setLeadModel(saved.leadModel ?? '')
    setWorkerModel(saved.workerModel ?? '')
    setIsolated(saved.isolated)
    setReview(saved.defaultReview)
    setBaseline(saved)
  }
  const changes = {
    ...(label.trim() !== (initialView.label || '') && { label: label.trim() }),
    ...(group.trim() !== (initialView.group || '') && { group: group.trim() || undefined }),
    ...(color !== initialView.color && { color }),
    ...(pinned !== !!initialView.pin && { pin: pinned }),
  }
  const changedView = Object.keys(changes).length > 0
  const keepSettings = pending || changedDefaults || changedView || orderOpen || layoutDraft
  function saveView() {
    if (changedView) view(p.id, changes)
  }
  async function run(type: string, data: Record<string, unknown> = {}) {
    setPending(true)
    try {
      await act(type, data)
      if (type === 'limits') saveView()
      if (type === 'reset') view(p.id, { zoom: 1, hiddenLayers: [], order: [], pins: [] })
      if (type === 'reconnect') setChecked(true)
      else if (!['confirmLogin', 'refreshSubagents', 'loginGemini'].includes(type)) close()
    } catch {
    } finally {
      setPending(false)
    }
  }
  return (
    <section
      className="preferences"
      data-workspace-draft={changedDefaults || changedView ? 'settings' : undefined}
    >
      <div className="pref-nav" ref={nav}>
        <h2>
          <SlidersHorizontal size={16} />
          Settings
        </h2>
        {tabs.map(([id, text, Icon]) => (
          <button key={id} data-section={id} aria-pressed={section === id} onClick={() => setSection(id)}>
            <Icon size={16} />
            {text}
          </button>
        ))}
      </div>
      <button className="icon-btn pref-close" aria-label="Close settings" onClick={close}>
        <X size={18} />
      </button>
      {orderOpen && (
        <Activity mode={section === 'project' ? 'visible' : 'hidden'}>
          <AccountOrder key={p.id} p={p} accounts={accounts} act={act} back={() => editOrder(false)} />
        </Activity>
      )}
      {(section === 'workspace' || layoutDraft) && (
        <Activity mode={section === 'workspace' ? 'visible' : 'hidden'}>
          <Appearance
            close={close}
            layoutPrompt={panel.layoutPrompt}
            ui={ui}
            focusLayouts={initial === 'layouts'}
            canHideDemo={s.projects.some((x) => !x.demo)}
            workspace={workspace}
            keepSettings={keepSettings}
            onLayoutDraft={setLayoutDraft}
          />
        </Activity>
      )}
      {section === 'workspace' ? null : section === 'keys' ? (
        <KeyEditor ui={ui} />
      ) : section === 'account' ? (
        <div className="pref-content">
          <h2>Connection</h2>
          {(snapshot ?? s).loginReviewError && (
            <p className="pref-recovery-card" role="alert">
              <strong>Relay couldn’t save the sign-in hold status.</strong> Check local storage before
              restarting Relay.
            </p>
          )}
          {disconnected && (
            <p role="status">
              Relay updates disconnected. All connection states and work counts below are last known and may
              be stale.
            </p>
          )}
          <div className="pref-row">
            <div>
              {multiple ? 'Codex accounts' : 'Codex CLI'}
              {!multiple && primary.accountChanged && ' · ' + primaryStatus}
              <small role="status">{pending ? 'Checking Codex…' : connectionHelp}</small>
            </div>
            <button className="btn" onClick={() => run('reconnect')} disabled={pending}>
              <RefreshCw size={14} />
              {multiple ? 'Refresh all' : 'Reconnect'}
            </button>
          </div>
          {multiple && <AccountRoster accounts={accounts} />}
          {!multiple && !primary.accountChanged && !primary.online && primary.error && (
            <details className="connection-details">
              <summary>Connection details</summary>
              <p>{primary.error}</p>
            </details>
          )}
          {p.demo && <p>Demo agents are simulated. Your connection applies to local repositories.</p>}
          {!multiple && primary.defaultModel && (
            <div className="pref-row">
              <div>{disconnected || primaryStatus !== 'Online' ? 'Last known default' : 'Default model'}</div>
              <small>{primary.defaultModel}</small>
            </div>
          )}
          {!multiple && !needsReview && primaryStatus !== 'Online' && (
            <p>Queued work may resume after reconnecting.</p>
          )}
          <div className="pref-row">
            <div>
              Claude subscriptions<small>Use multiple Claude Code profiles side by side in Terminal.</small>
            </div>
            <button
              className="btn"
              aria-expanded={claudeOpen}
              disabled={disconnected}
              onClick={() => setClaudeOpen(!claudeOpen)}
            >
              {claudeOpen ? 'Hide profiles' : 'Manage profiles'}
            </button>
          </div>
          {claudeOpen && (
            <ClaudeProfiles
              onOpen={
                p.demo || !p.cwd || disconnected
                  ? undefined
                  : ({ name }) => open({ kind: 'terminal', claudeProfile: name })
              }
            />
          )}
          {subagentAccounts.length > 0 && (
            <section aria-label="Subagent connections">
              <h3>Subagent models</h3>
              <p>
                Open New task on a project lead and choose Subagent models to approve accounts for that task.
              </p>
              {subagentAccounts.map(({ provider, account, choices, state, personal }) => (
                <div className="pref-row" key={provider + ':' + account}>
                  <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                    {provider === 'gemini' ? 'Google' : provider === 'claude' ? 'Claude Code' : 'Codex'} ·{' '}
                    {account}
                    <small>
                      {state} · {provider === 'codex' ? 'Checkout worker' : 'Text only'}
                    </small>
                    {choices.length > 0 && (
                      <small>{[...new Set(choices.map((c) => c.label))].join(', ')}</small>
                    )}
                  </div>
                  {personal && (
                    <button
                      type="button"
                      className="btn"
                      disabled={pending || disconnected}
                      onClick={() => run('refreshSubagents')}
                    >
                      Refresh models
                    </button>
                  )}
                  {provider === 'gemini' && (
                    <button
                      type="button"
                      className="btn"
                      disabled={pending || disconnected || state === 'Signing in'}
                      onClick={() => run(state === 'Ready' ? 'refreshSubagents' : 'loginGemini', { account })}
                    >
                      {state === 'Ready'
                        ? 'Refresh models'
                        : state === 'Signing in'
                          ? 'Signing in…'
                          : 'Sign in'}
                    </button>
                  )}
                </div>
              ))}
            </section>
          )}
          <ConnectionRecovery
            blocked={pending || disconnected}
            confirm={(accountId, expectedLoginReview) =>
              run('confirmLogin', { accountId, expectedLoginReview })
            }
            snapshot={{ ...s, ...snapshot, projects }}
            current={p.id}
            openThread={(id) => open({ kind: 'thread', id })}
            openProjectThread={
              keepSettings && openProjectThread
                ? (project, worker) => openProjectThread(project, worker, true)
                : openProjectThread
            }
          />
          <details className="connection-details pref-account-setup">
            <summary>Set up additional accounts</summary>
            <p>
              Google uses a separate Antigravity CLI profile. Run{' '}
              <code>npm run gemini:login -- personal</code> in the Relay source folder, then restart Relay.
              Use a different label for each Google account.
            </p>
            <p>
              Persistent Claude workers require a dedicated API key and an approved model list in{' '}
              <code>RELAY_CLAUDE_ACCOUNTS</code>. See the Claude integration guide in the repository. Never
              enter keys in chat.
            </p>
            <p>
              Set <code>RELAY_CODEX_ACCOUNTS</code> to a JSON array such as{' '}
              <code>{'[{"name":"Work","home":"/absolute/path"}]'}</code>. Give each account a unique name and
              a separate, existing Codex home. Leave out credentials. Restart Relay to apply changes.
            </p>
          </details>
          <p>
            Live agents work in the assigned checkout with write access. Permission requests go to the inbox.
            Connection status does not verify identity, billing or quota.
          </p>
          <NotificationSettings projects={projects} />
          <h4>Data storage</h4>
          <p>
            Project history, task details and agent instructions stay in your local Relay database.
            Preferences, templates and drafts stay in this browser.
          </p>
        </div>
      ) : orderOpen ? null : (
        <form
          className="project-preferences"
          onSubmit={(e) => {
            e.preventDefault()
            if (pending) return
            if (!changedDefaults) {
              saveView()
              close()
              return
            }
            if (stale || missingCatalog) return
            run('limits', {
              expectedDefaults: baseline,
              workerLimit: Number(limit),
              model: p.demo || !s.models?.length ? undefined : model,
              effort: p.demo || !s.models?.length ? undefined : effort,
              ...(changedPolicy && { effortPolicy }),
              ...roleChanges,
              isolated: p.demo ? false : isolated,
              defaultReview: review,
            })
          }}
        >
          <div
            className="pref-content"
            ref={projectContent}
            inert={pending}
            onFocusCapture={(event) => {
              lastControl.current = event.target
            }}
          >
            <h2>Project settings</h2>
            <p className="single-path" title={p.cwd}>
              {p.cwd || 'Orbit · Demo project'}
            </p>
            <label className="pref-row">
              <div>
                Display name<small>Only in this browser</small>
              </div>
              <input
                value={label}
                maxLength={60}
                placeholder={originalName}
                onChange={(e) => setLabel(e.target.value)}
              />
            </label>
            <label className="pref-row">
              <div>
                Project group<small>{pinned ? 'Pinned projects stay on top' : 'Only in this browser'}</small>
              </div>
              <input
                aria-label="Project group"
                list={list}
                value={group}
                placeholder="No group"
                maxLength={40}
                autoComplete="off"
                onChange={(e) => setGroup(e.target.value)}
              />
              <datalist id={list}>
                {[...groups].sort().map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>
            <div className="pref-row">
              <div>Folder color</div>
              <Swatches value={color} change={(v) => setColor(v === color ? undefined : v)} />
            </div>
            <Switch title="Pin project" value={pinned} change={setPinned} />
            <h4>Agent defaults</h4>
            {!p.demo && !s.models?.length && (
              <p>Connect to Codex to choose a default model and reasoning effort.</p>
            )}
            {!p.demo && !!s.models?.length && (
              <>
                <label className="pref-row">
                  <div>Model</div>
                  <select
                    value={model}
                    onChange={(e) => {
                      setModel(e.target.value)
                      setEffort('')
                    }}
                  >
                    <option value="">Automatic</option>
                    {model && !selected && <option value={model}>{model} · saved</option>}
                    {s.models.map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </label>
                {effortPolicy === 'off' && !!selected?.efforts?.length && (
                  <label className="pref-row">
                    <div>Reasoning effort</div>
                    <select value={effort} onChange={(e) => setEffort(e.target.value)}>
                      <option value="">
                        Default {selected.defaultEffort ? '· ' + selected.defaultEffort : ''}
                      </option>
                      {effort && !selected.efforts.includes(effort) && (
                        <option value={effort}>{effort} · saved</option>
                      )}
                      {selected.efforts.map((v) => (
                        <option key={v} value={v}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {!p.demo && (multiple || !!p.accountRecommendations?.order.length) && (
              <div className="pref-row">
                <div>
                  Account recommendations
                  <small>
                    {p.accountRecommendations?.order.length
                      ? p.accountRecommendations.order.length + ' approved · Mission previews only'
                      : 'Off · Mission previews only'}
                  </small>
                </div>
                <button ref={orderButton} type="button" className="btn" onClick={() => editOrder(true)}>
                  Review accounts
                </button>
              </div>
            )}
            {!p.demo && (
              <RoleEffortPolicy
                project={{ ...p, model, effort, effortPolicy, leadModel, workerModel }}
                choices={choices}
                changeLeadModel={setLeadModel}
                changeWorkerModel={setWorkerModel}
                snapshot={s}
                disabling={changedPolicy && effortPolicy === 'off'}
                change={setEffortPolicy}
              />
            )}
            {!p.demo && (
              <Switch
                title="Isolate new agents in Git worktrees"
                detail="Each starts at the current commit. Uncommitted changes stay in the original checkout."
                value={isolated}
                change={setIsolated}
              />
            )}
            <Switch
              title="Review results by default"
              detail="Hold dependent tasks until you accept the result."
              value={review}
              change={setReview}
            />
            <h4>Delegation</h4>
            <label className="pref-row">
              <div>
                Team size limit
                <small>
                  {workers.length} active · {slots} new {slots === 1 ? 'agent' : 'agents'} allowed
                </small>
              </div>
              <input
                aria-label="Team size limit"
                type="number"
                min="0"
                step="1"
                required
                value={limit}
                onChange={(e) => setLimit(e.target.value)}
              />
            </label>
            <p>
              {lead
                ? lead.name + ' can assign work to teammates.'
                : 'Choose a lead when creating or editing an agent.'}{' '}
              Set a limit above the current team size to let the lead add agents. Zero disables automatic
              creation.
            </p>
            {p.demo && (
              <>
                <h4>Example data</h4>
                <p>Demo actions stay in the example. Open a Git repository to run live Codex threads.</p>
                <button
                  type="button"
                  className="btn pref-reset"
                  disabled={pending}
                  onClick={() => (reset ? run('reset') : setReset(true))}
                >
                  {reset ? 'Confirm reset of Orbit demo' : 'Reset demo'}
                </button>
              </>
            )}
          </div>
          <div className="pref-actions">
            {(stale || missingCatalog) && (
              <div role="status" className="pref-stale">
                {stale
                  ? 'Project defaults changed.'
                  : missingRole
                    ? 'A selected role model is unavailable.'
                    : 'The model list is unavailable.'}{' '}
                <button type="button" className="btn" disabled={pending} onClick={reloadDefaults}>
                  Reload defaults
                </button>
              </div>
            )}
            <button className="btn" type="button" onClick={close}>
              Cancel
            </button>
            <button
              className="btn primary"
              type="submit"
              disabled={pending || (changedDefaults && (stale || missingCatalog))}
            >
              Save settings
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
