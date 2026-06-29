import { useRef, useState, useLayoutEffect } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Crown,
  Ellipsis,
  Folder,
  FolderOpen,
  GitCompare,
  MessageSquarePlus,
  PenLine,
  Pin,
  PinOff,
  Plus,
  Settings,
  UserRoundCog,
  type LucideIcon,
} from 'lucide-react'
import { Avatar } from './Avatar'
import type { Go, Nav, Page } from './Work'
import type { Project, Worker } from './types'
import { arrange, colors, type WorkspacePrefs } from './preferences'
import { status } from './model'
import { draftKey, useLocalText } from './localDrafts'

function Draft({ project, id }: { project: string; id: string }) {
  const { text } = useLocalText(draftKey(project, id))
  return text.trim() ? <PenLine size={12} className="has-draft" aria-label="Unsent draft" /> : null
}
type Props = {
  projects: Project[]
  current: Project
  page: Page
  go: Go
  nav: Nav
  ui: WorkspacePrefs
  active?: string
}
type Menu = { project: Project; worker?: Worker; x: number; y: number }
export function ProjectTree({ projects, current, page, go, nav, ui, active }: Props) {
  const { prefs, view } = ui
  const [menu, setMenu] = useState<Menu>()
  const popup = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (menu) popup.current?.focus({ preventScroll: true })
  }, [menu])
  const drag = useRef<{ project: string; id: string } | null>(null)
  const [over, setOver] = useState('')
  function reveal(el: HTMLElement, project: Project, worker?: Worker) {
    const rect = el.getBoundingClientRect()
    setMenu({
      x: Math.min(window.innerWidth - 211, Math.max(8, rect.right - 16)),
      y: Math.max(6, Math.min(window.innerHeight - 270, rect.bottom - 12)),
      project,
      worker,
    })
  }
  function reorder(p: Project, id: string, to: string) {
    const order = arrange(p, prefs).map((w) => w.id)
    const at = order.indexOf(to)
    if (id === to || at < 0 || !order.includes(id)) return
    order.splice(order.indexOf(id), 1)
    order.splice(at, 0, id)
    ui.update({ sort: 'manual' })
    view(p.id, { order })
  }
  function actions({ project: p, worker: w, x, y }: Menu) {
    const pv = prefs.projectViews[p.id] || {}
    const pins = pv.pins || []
    const rows = arrange(p, prefs)
    const index = rows.findIndex((z) => z.id === w?.id)
    const isPinned = !!(w ? pins.includes(w.id) : pv.pin)
    const changePin = () =>
      view(p.id, w ? { pins: isPinned ? pins.filter((k) => k !== w.id) : [...pins, w.id] } : { pin: !pv.pin })
    const item = (Icon: LucideIcon, text: string, action: () => void, disabled = false) => (
      <button
        role="menuitem"
        disabled={disabled}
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
        () => reorder(p, w!.id, target.id),
        !target || pins.includes(target.id) !== isPinned,
      )
    }
    return (
      <div
        className="side-popup-shade"
        onClick={() => setMenu(undefined)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation()
            setMenu(undefined)
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          setMenu(undefined)
        }}
      >
        <div className="side-popup" role="menu" tabIndex={-1} ref={popup} style={{ top: y, left: x }}>
          <small>{w?.name || p.name}</small>
          {item(
            isPinned ? PinOff : Pin,
            (isPinned ? 'Unpin ' : 'Pin ') + (w ? 'agent' : 'project'),
            changePin,
          )}
          {w && (
            <>
              {move(-1)}
              {move(1)}
            </>
          )}
          <hr />
          {item(Plus, w ? 'Assign task' : 'Add agent', () =>
            go(w ? { kind: 'task', worker: w.id } : { kind: 'worker' }, p),
          )}
          {w && item(MessageSquarePlus, 'Send message', () => go({ kind: 'message', source: w.id }, p))}
          {item(GitCompare, 'Review changes', () => go({ kind: 'git', worker: w?.id }, p))}
          {w
            ? item(UserRoundCog, 'Edit agent', () => go({ kind: 'worker', id: w.id }, p))
            : item(Settings, 'Project settings', () => go({ kind: 'settings' }, p))}
        </div>
      </div>
    )
  }
  return (
    <div className="projects">
      {projects
        .filter((p) => !p.demo || prefs.showDemo || current.demo)
        .map((project) => {
          const v = prefs.projectViews[project.id] || {}
          const chosen = project.id === current.id
          const expanded = !v.collapsed && (!project.demo || current.demo)
          const workers = arrange(project, prefs)
          const needs = project.issues.filter((i) => !i.closed).length
          const Icon = expanded ? FolderOpen : Folder
          const local = page === 'list' || page === 'office'
          const showProject = () => nav(local ? page : 'office', project)
          return (
            <div key={project.id} className="side-project">
              <div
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
                  {v.pin && <Pin size={12} />}
                  {project.demo ? <small>Demo</small> : !!needs && <em>{needs}</em>}
                </button>
                <button
                  className="tree-menu"
                  aria-label={'Options for project ' + project.name}
                  onClick={(e) => reveal(e.currentTarget, project)}
                >
                  <Ellipsis size={15} />
                </button>
              </div>
              {expanded && (
                <div className="team">
                  {workers.map((w) => {
                    const pinned = !!v.pins?.includes(w.id)
                    return (
                      <div
                        key={w.id}
                        className={
                          'agent-link' +
                          (w.id === active ? ' active' : '') +
                          (over === w.id ? ' reorder' : '')
                        }
                        draggable
                        onContextMenu={(e) => {
                          e.preventDefault()
                          reveal(e.currentTarget, project, w)
                        }}
                        onDragStart={(e) => {
                          drag.current = { project: project.id, id: w.id }
                          e.dataTransfer.effectAllowed = 'move'
                          e.dataTransfer.setData('text/plain', w.name)
                        }}
                        onDragOver={(e) => {
                          const d = drag.current
                          if (!d || d.project !== project.id || !!v.pins?.includes(d.id) !== pinned) return
                          e.preventDefault()
                          setOver(w.id)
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
                        <button
                          className="agent-main"
                          onClick={() => go({ kind: 'thread', id: w.id }, project)}
                          title={w.role}
                        >
                          <Avatar skin={w.skin} size={24} />
                          <span>{w.name}</span>
                          {w.lead && <Crown className="crown" size={13} />}
                          {pinned && <Pin size={12} color="var(--accent)" />}
                          <Draft project={project.id} id={w.id} />
                          <i className={'dot ' + status(project, w)} />
                        </button>
                        <button
                          className="tree-menu"
                          aria-label={'Options for agent ' + w.name}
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
        })}
      {menu && actions(menu)}
    </div>
  )
}

export function ResizeHandle({ ui, side }: { ui: WorkspacePrefs; side: 'sidebar' | 'chat' }) {
  const sidebar = side === 'sidebar'
  const min = sidebar ? 200 : 360
  const max = sidebar ? 340 : 690
  const key = sidebar ? 'sidebarWidth' : 'chatWidth'
  const size = ui.prefs[key] || (sidebar ? 230 : 430)
  const start = useRef(0)
  const resize = (width: number) => ui.update({ [key]: Math.max(min, Math.min(max, width)) })
  return (
    <div
      className={'resize-handle ' + side + '-handle'}
      role="separator"
      aria-orientation="vertical"
      aria-label={'Resize ' + side}
      tabIndex={0}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      onPointerDown={(e) => {
        start.current =
          e.currentTarget.parentElement!.getBoundingClientRect().width + (sidebar ? -1 : 1) * e.clientX
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(Math.round(start.current + (sidebar ? 1 : -1) * e.clientX))
      }}
      onDoubleClick={() => ui.update({ [key]: undefined })}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          resize(size + (e.key === 'ArrowLeft' ? -10 : 10) * (sidebar ? 1 : -1))
        }
      }}
    />
  )
}
