import { outline, threadTopics, useThreadNames } from './threadOutline'
import './thread-outline.css'
import { agentLabels, agentLabel } from './agentLabel'
import { useRef, useState, useLayoutEffect } from 'react'
import {
  AlarmClock,
  ArrowDown,
  ArrowUp,
  BellRing,
  Blocks,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  GitBranch,
  Crown,
  Ellipsis,
  Folder,
  FolderOpen,
  GitCompare,
  LocateFixed,
  MessageSquarePlus,
  Moon,
  PenLine,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Settings,
  Target,
  UserRoundCog,
  type LucideIcon,
} from 'lucide-react'
import { ProjectGroups } from './ProjectGroups'
import { projectTags } from './projectLabels'
import { Avatar } from './Avatar'
import { isProjectPage, type Go, type Nav, type Page } from './Work'
import type { Account, Project, Worker } from './types'
import { threadAccounts } from './work/threadAccount'
import { arrange, chord, colors, commands, shortcut, type WorkspacePrefs } from './preferences'
import { priorityIssue, status } from './model'
import { draftKey, useDraftPresence } from './localDrafts'
import { unique, uniqueById } from './records'
import { attentionScope, isPermission, threadKey } from './attention/signals.mjs'
import { useAttention } from './attention/useAttention'
import './navigation.css'

export function MissionsShortcut({ p, go }: { p: Project; go: Go }) {
  return (
    <button title={'Missions in ' + p.name} onClick={() => go({ kind: 'missions' }, p)}>
      <Target size={17} />
      Missions
    </button>
  )
}

function Draft({ project, id }: { project: string; id: string }) {
  const present = useDraftPresence([draftKey(project, id)])
  return present === '1' ? <PenLine size={12} className="has-draft" aria-label="Unsent draft" /> : null
}
type Props = {
  accounts?: Account[]
  projects: Project[]
  current: Project
  page: Page
  go: Go
  nav: Nav
  ui: WorkspacePrefs
  activeThread?: string
}
type Menu = { project: string; worker?: string; anchor: HTMLElement }
export function ProjectTree({ projects, current, page, go, nav, ui, activeThread, accounts }: Props) {
  const { prefs, view } = ui
  const tags = projectTags(projects)
  const projectTitle = (p: Project) => (tags.has(p.id) ? p.name + ' · ' + tags.get(p.id) : p.name)
  const focus = useAttention(projects)
  const { saved } = useThreadNames()
  const [folded, fold] = useState(new Set<string>())
  useLayoutEffect(() => {
    if (!activeThread) return
    const chain = outline(visible(current)).parents
    let node = current.workers.find((w) => threadKey(current, w.id) === activeThread)
    const next = new Set(folded)
    while (node && (node = chain.get(node))) next.delete(threadKey(current, node.id))
    if (next.size !== folded.size) fold(next)
  }, [activeThread])
  const hiddenCount = attentionScope(projects, current, focus).quiet.size
  const visible = (p: Project) => arrange(p, prefs).filter((w) => !focus.hidden(p, w))
  const [menu, setMenu] = useState<Menu>()
  const popup = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const menuProject = unique(projects, menu?.project)
  const candidate = menuProject && unique(menuProject.workers, menu?.worker)
  const menuWorker =
    menuProject && candidate && !candidate.archived && !focus.hidden(menuProject, candidate)
      ? candidate
      : undefined
  useLayoutEffect(() => {
    const el = popup.current
    if (!menu) {
      const target = returnFocus.current
      returnFocus.current = null
      if (target?.isConnected) {
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: 'nearest' })
      }
      return
    }
    if (!el || !menu.anchor.isConnected) {
      setMenu(undefined)
      return
    }
    const position = () => {
      const rect = menu.anchor.getBoundingClientRect()
      el.style.left = Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, rect.right - 16)) + 'px'
      el.style.top = Math.max(8, Math.min(window.innerHeight - el.offsetHeight - 8, rect.bottom - 12)) + 'px'
    }
    position()
    el.focus({ preventScroll: true })
    const observer = new ResizeObserver(position)
    observer.observe(el)
    window.addEventListener('resize', position)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
    }
  }, [menu, !!menuProject, !!menuWorker])
  const drag = useRef<{ project: string; id: string } | null>(null)
  const [over, setOver] = useState('')
  function reveal(el: HTMLElement, project: Project, worker?: Worker) {
    setMenu({
      anchor: el.querySelector<HTMLElement>('.tree-menu') || el,
      project: project.id,
      worker: worker?.id,
    })
  }
  function reorder(p: Project, id: string, to: string) {
    const from = unique(p.workers, id)
    const target = unique(p.workers, to)
    if (!from || !target || unique(projects, p.id) !== p || focus.hidden(p, from) || focus.hidden(p, target))
      return
    const groups = outline(visible(p)).parents
    if (groups.get(from) !== groups.get(target)) return
    const pins = new Set(prefs.projectViews[p.id]?.pins)
    const pinned = pins.has(id)
    if (pinned !== pins.has(to)) return
    const order = arrange(p, prefs)
      .filter((w) => !pinned || pins.has(w.id))
      .map((w) => w.id)
    const at = order.indexOf(to)
    if (id === to || at < 0 || !order.includes(id)) return
    order.splice(order.indexOf(id), 1)
    order.splice(at, 0, id)
    if (pinned) return view(p.id, { pinOrder: order })
    ui.update({ sort: 'manual' })
    view(p.id, { order })
  }
  function actions(p: Project, w?: Worker) {
    const title = w
      ? agentLabel(
          p.workers.filter((other) => !other.archived),
          w,
        )
      : projectTitle(p)
    const pv = prefs.projectViews[p.id] || {}
    const pins = pv.pins || []
    const shown = visible(p)
    const groups = outline(shown).parents
    const rows = shown.filter((worker) => groups.get(worker) === (w && groups.get(w)))
    const index = rows.findIndex((z) => z.id === w?.id)
    const reason = w && focus.reason(p, w)
    const issue = w && priorityIssue(p.issues.filter((i) => i.worker === w.id))
    const urgent = w && focus.urgent.find((u) => u.project.id === p.id && u.worker === w.id)
    const isPinned = !!(w ? pins.includes(w.id) : pv.pin)
    function keepFocus(action: () => void) {
      return () => {
        returnFocus.current = menu?.anchor ?? null
        action()
      }
    }
    const changePin = keepFocus(() =>
      view(
        p.id,
        w ? { pins: isPinned ? pins.filter((k) => k !== w.id) : [...pins, w.id] } : { pin: !pv.pin },
      ),
    )
    const item = (Icon: LucideIcon, text: string, action: () => void, disabled = false, title?: string) => (
      <button
        role="menuitem"
        disabled={disabled}
        title={title}
        onClick={() => {
          setMenu(undefined)
          action()
        }}
      >
        <Icon size={15} />
        {text}
      </button>
    )
    const move = (offset: number) => {
      const target = rows[index + offset]
      return item(
        offset < 0 ? ArrowUp : ArrowDown,
        offset < 0 ? 'Move up' : 'Move down',
        keepFocus(() => reorder(p, w!.id, target.id)),
        !target || pins.includes(target.id) !== isPinned || !unique(p.workers, target.id),
        isPinned ? 'Reorder pinned chats in this project' : undefined,
      )
    }
    return (
      <div
        className="side-popup-shade"
        onClick={() => setMenu(undefined)}
        onKeyDown={(e) => {
          // Leave the menu before workspace navigation. Quick Open can then
          // restore focus to this project's trigger if the user cancels.
          const combo = chord(e.nativeEvent)
          if (e.key === 'Escape' || (combo && commands.some((id) => shortcut(prefs, id) === combo))) {
            if (e.key === 'Escape') e.stopPropagation()
            menu?.anchor.focus({ preventScroll: true })
            setMenu(undefined)
          } else if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(e.key)) {
            e.preventDefault()
            const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')]
            const i = buttons.findIndex((b) => b === document.activeElement)
            const back = e.key === 'ArrowUp' || (e.key === 'Tab' && e.shiftKey)
            const next = back ? (i <= 0 ? buttons.length - 1 : i - 1) : (i + 1) % buttons.length
            buttons[e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : next]?.focus()
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu(undefined)
        }}
      >
        <div className="side-popup" role="menu" aria-label={title} tabIndex={-1} ref={popup}>
          <small data-qualified={(w ? title !== w.name : tags.has(p.id)) || undefined}>{title}</small>
          {item(
            isPinned ? PinOff : Pin,
            (isPinned ? 'Unpin ' : 'Pin ') + (w ? 'agent' : 'project'),
            changePin,
          )}
          {w && (
            <>
              {move(-1)}
              {move(1)}
              {isPinned &&
                pv.pinOrder &&
                item(
                  RotateCcw,
                  'Follow agent sort',
                  keepFocus(() => view(p.id, { pinOrder: undefined })),
                  false,
                  'Reset the order of pinned chats in this project',
                )}
            </>
          )}
          <hr />
          {item(Plus, w ? 'Assign task' : 'Add agent', () =>
            go(w ? { kind: 'task', worker: w.id } : { kind: 'worker' }, p),
          )}
          {w && item(GitBranch, 'New subthread', () => go({ kind: 'worker', parentThread: w.id }, p))}
          {w && item(LocateFixed, 'Show in Office', () => go({ kind: 'desk', id: w.id }, p))}
          {w && item(MessageSquarePlus, 'Send message', () => go({ kind: 'message', source: w.id }, p))}
          {!w && item(Target, 'Missions', () => go({ kind: 'missions' }, p))}
          {item(GitCompare, 'Review changes', () => go({ kind: 'git', worker: w?.id }, p))}
          {!w && item(Blocks, 'Project tools', () => go({ kind: 'tools' }, p))}
          {w
            ? item(UserRoundCog, 'Edit agent', () => go({ kind: 'worker', id: w.id }, p))
            : item(Settings, 'Project settings', () => go({ kind: 'settings' }, p))}
          {w && (
            <>
              <hr />
              {reason ? (
                item(
                  BellRing,
                  issue && isPermission(issue)
                    ? 'Review permission'
                    : issue
                      ? 'Review decision'
                      : 'Review · ' + (urgent?.label || reason),
                  () =>
                    go(issue ? { kind: 'issue', id: issue.id } : urgent?.panel || { kind: 'attention' }, p),
                  false,
                  'Resolve this alert before snoozing the thread.',
                )
              ) : (
                <>
                  {item(
                    AlarmClock,
                    'Snooze for 1 hour',
                    () => focus.snooze(p, w),
                    false,
                    'Hide until the next update or one hour from now. Work continues.',
                  )}
                  {item(
                    CheckCheck,
                    'Settle until update',
                    () => focus.settle(p, w),
                    false,
                    'Hide until the next reply, assignment or alert. Work continues.',
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>
    )
  }
  return (
    <div className="projects">
      {hiddenCount > 0 && (
        <button
          className="hidden-threads"
          onClick={() => go({ kind: 'attention', tab: 'threads' })}
          title="Manage snoozed and settled threads"
        >
          <Moon size={15} />
          {hiddenCount} hidden {hiddenCount === 1 ? 'thread' : 'threads'}
          <ChevronRight size={14} />
        </button>
      )}
      <ProjectGroups
        projects={projects.filter((p) => !p.demo || prefs.showDemo || current.demo)}
        current={current}
        ui={ui}
      >
        {(project) => {
          const v = prefs.projectViews[project.id] || {}
          const tag = tags.get(project.id)
          const chosen = project.id === current.id
          const expanded = !v.collapsed && (!project.demo || current.demo)
          const workers = visible(project)
          const topics = expanded ? threadTopics(project, saved) : new Map<string, string>()
          const tree = outline(workers)
          const uniqueWorkers = new Set(uniqueById(project.workers))
          const validProject = unique(projects, project.id) === project
          const labels = agentLabels(project.workers.filter((other) => !other.archived))
          const lookup = expanded ? threadAccounts(project, accounts) : undefined
          const needs = project.issues.filter((i) => !i.closed).length
          const Icon = expanded ? FolderOpen : Folder
          const local = isProjectPage(page)
          const showProject = () => nav(local ? page : 'office', project)
          return (
            <div key={project.id} className="side-project">
              <div
                data-qualified={tag ? true : undefined}
                className={'project-title ' + (chosen && local ? 'selected' : '')}
                onContextMenu={(e) => {
                  e.preventDefault()
                  reveal(e.currentTarget, project)
                }}
              >
                <button
                  className="fold"
                  title={expanded ? 'Collapse project' : 'Expand project'}
                  onClick={() =>
                    project.demo && !current.demo ? showProject() : view(project.id, { collapsed: expanded })
                  }
                >
                  {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
                <button className="project-name" title={project.cwd || 'Demo project'} onClick={showProject}>
                  <Icon
                    size={17}
                    color={v.color ? colors[v.color][ui.theme === 'dark' ? 1 : 0] : undefined}
                  />
                  <strong>{project.name}</strong>
                  {tag && <bdi>· {tag}</bdi>}
                  {v.pin && <Pin size={12} />}
                  {project.demo ? <small>Demo</small> : !!needs && <em>{needs}</em>}
                </button>
                <button
                  className="tree-menu"
                  aria-haspopup="menu"
                  aria-expanded={menu?.project === project.id && !menu.worker}
                  aria-label={'Options for project ' + projectTitle(project)}
                  onClick={(e) => reveal(e.currentTarget, project)}
                >
                  <Ellipsis size={15} />
                </button>
              </div>
              {expanded && (
                <div className="team">
                  {tree
                    .rows((w) => folded.has(threadKey(project, w.id)))
                    .map(({ worker: w, depth, count, closed }) => {
                      const topic = topics.get(w.id)
                      const name = labels.get(w.id) ?? w.name
                      const profile = lookup?.(w)
                      const title =
                        profile || name !== w.name
                          ? [name, w.role, profile].filter(Boolean).join(' · ')
                          : w.role
                      const key = threadKey(project, w.id)
                      const active = activeThread === key
                      const pinned = !!v.pins?.includes(w.id)
                      const available = validProject && uniqueWorkers.has(w)
                      const qualified = name !== w.name
                      const marks = (
                        <>
                          {w.lead && <Crown className="crown" size={13} />}
                          {pinned && <Pin size={12} color="var(--accent)" />}
                          {available && <Draft project={project.id} id={w.id} />}
                        </>
                      )
                      return (
                        <div
                          key={key}
                          className={
                            'agent-link' + (active ? ' active' : '') + (over === key ? ' reorder' : '')
                          }
                          data-depth={depth}
                          style={depth ? { marginLeft: Math.min(depth, 4) * 12 } : undefined}
                          draggable={available}
                          onContextMenu={(e) => {
                            e.preventDefault()
                            if (available) reveal(e.currentTarget, project, w)
                          }}
                          onDragStart={(e) => {
                            drag.current = { project: project.id, id: w.id }
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('text/plain', w.name)
                          }}
                          onDragOver={(e) => {
                            const d = drag.current
                            if (!d || d.project !== project.id || !!v.pins?.includes(d.id) !== pinned) {
                              setOver('')
                              return
                            }
                            e.preventDefault()
                            setOver(key)
                          }}
                          onDragEnd={() => {
                            drag.current = null
                            setOver('')
                          }}
                          onDrop={(e) => {
                            e.preventDefault()
                            const d = drag.current
                            if (d?.project === project.id) reorder(project, d.id, w.id)
                            drag.current = null
                            setOver('')
                          }}
                        >
                          {!!count && (
                            <button
                              className="branch-fold"
                              aria-expanded={!closed}
                              aria-label={(closed ? 'Expand' : 'Collapse') + ' subthreads of ' + name}
                              title={count + ' subthreads'}
                              onClick={() => {
                                const next = new Set(folded)
                                if (closed) next.delete(key)
                                else next.add(key)
                                fold(next)
                              }}
                            >
                              {closed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            </button>
                          )}
                          <button
                            className="agent-main"
                            data-topic={!!topic || undefined}
                            aria-description={topic}
                            data-profile={profile ? true : undefined}
                            data-qualified={qualified || undefined}
                            aria-current={active || undefined}
                            onClick={() => go({ kind: 'thread', id: w.id }, project)}
                            title={topic ? topic + ' · ' + title : title}
                          >
                            <Avatar skin={w.skin} size={24} />
                            {topic ? (
                              <span className="tree-topic">
                                <strong>{topic}</strong>
                                <span>{w.name}</span>
                              </span>
                            ) : profile && name !== w.name ? (
                              <span className="tree-thread">
                                <span>{w.name}</span>
                                <bdi>{name.slice(w.name.length)}</bdi>
                              </span>
                            ) : (
                              <span>{w.name}</span>
                            )}
                            {!profile && !qualified && marks}
                            <i className={'dot ' + status(project, w)} />
                            {profile && (
                              <small>
                                <bdi>
                                  {topic && qualified ? name.slice(w.name.length) + ' · ' : ''}
                                  {profile}
                                </bdi>
                                {marks}
                              </small>
                            )}
                            {!profile && qualified && (
                              <span className="tree-identity">
                                <bdi>{name.slice(w.name.length)}</bdi>
                                {marks}
                              </span>
                            )}
                          </button>
                          <button
                            className="tree-menu"
                            disabled={!available}
                            aria-haspopup="menu"
                            aria-expanded={menu?.project === project.id && menu.worker === w.id}
                            aria-label={'Options for agent ' + name}
                            aria-description={projectTitle(project) + (pinned ? ' · Pinned' : '')}
                            onClick={(e) => reveal(e.currentTarget, project, w)}
                          >
                            <Ellipsis size={15} />
                          </button>
                        </div>
                      )
                    })}
                  <button className="add-agent" onClick={() => go({ kind: 'worker' }, project)}>
                    <Plus size={16} />
                    Add agent
                  </button>
                </div>
              )}
            </div>
          )
        }}
      </ProjectGroups>
      {menu && menuProject && (!menu.worker || menuWorker) && actions(menuProject, menuWorker)}
    </div>
  )
}

export function ResizeHandle({ ui, side }: { ui: WorkspacePrefs; side: 'sidebar' | 'chat' }) {
  const sidebar = side === 'sidebar'
  const direction = (sidebar ? ui.prefs.sidebarSide !== 'right' : ui.prefs.chatSide === 'left') ? 1 : -1
  const min = sidebar ? 200 : 360
  // Keep the requested width in preferences. A temporary viewport cap
  // shouldn't overwrite the user's preferred size for a larger screen.
  // A keypress or drag can arrive before React renders a viewport change.
  const maximum = () => (sidebar ? 340 : Math.min(690, Math.round(window.innerWidth * 0.42)))
  const key = sidebar ? 'sidebarWidth' : 'chatWidth'
  const handle = useRef<HTMLDivElement>(null)
  const start = useRef(0)
  const [size, setSize] = useState(min)
  useLayoutEffect(() => {
    const pane = handle.current!.parentElement!
    const measure = () => {
      if (pane.offsetWidth) setSize(pane.offsetWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pane)
    return () => observer.disconnect()
  }, [])
  const resize = (width: number) => {
    const next = Math.max(min, Math.min(maximum(), Math.round(width)))
    if (next !== handle.current!.parentElement!.offsetWidth) ui.update({ [key]: next })
  }
  return (
    <div
      ref={handle}
      className={'resize-handle ' + side + '-handle'}
      role="separator"
      aria-orientation="vertical"
      aria-label={'Resize ' + side}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={maximum()}
      aria-valuenow={size}
      aria-valuetext={size + ' pixels'}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return
        start.current = e.currentTarget.parentElement!.getBoundingClientRect().width - direction * e.clientX
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(start.current + direction * e.clientX)
      }}
      onDoubleClick={() => ui.update({ [key]: undefined })}
      onKeyDown={(e) => {
        if (e.key === 'Home' || e.key === 'End') {
          e.preventDefault()
          resize(e.key === 'Home' ? min : maximum())
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          // Read the rendered width even between consecutive observer frames.
          const current = e.currentTarget.parentElement!.offsetWidth
          resize(current + (e.key === 'ArrowLeft' ? -10 : 10) * direction)
        }
      }}
    />
  )
}
