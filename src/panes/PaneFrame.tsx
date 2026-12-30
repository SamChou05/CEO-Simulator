import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  ExternalLink,
  FileText,
  Globe,
  LayoutDashboard,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Minimize2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rows2,
  Sparkles,
  SquareCode,
  Workflow,
  X,
} from 'lucide-react'
import {
  panes as allPanes,
  nameProblem,
  projectNameKey,
  projectNameLimit,
  tabTitleLimit,
  visibleTab,
} from './layout'
import type { Command, Kind, Layout, Node, Pane, Project, Split, Tab } from './model'
import './frame.css'

type Props = {
  layout: Layout
  dispatch: (command: Command, onSaved?: (result: Layout) => void) => void
  render: (tab: Tab, active: boolean) => ReactNode
  popout: (tab: Tab) => void
  exit: () => void
  review: () => void
  spaceMenu?: ReactNode
  utilities?: ReactNode
}
type NameRequest = { type: 'project' } | { type: 'rename'; tab: Tab; project: string }
type PaneAction = { label: string; run: (keyboard: boolean) => void }
type FrameDispatch = (command: Command, keyboard?: boolean) => void
type FocusRequest = {
  project: string
  saved?: Layout
} & ({ action: 'split' | 'add' } | { action: 'move' | 'close' | 'restore'; pane: string; tab: string })
const tabKinds = [
  ['chat', 'Chat', MessageSquare],
  ['document', 'Document', FileText],
  ['browser', 'Browser', Globe],
  ['dashboard', 'Dashboard', LayoutDashboard],
  ['app', 'App', LayoutGrid],
  ['coding', 'Coding', SquareCode],
  ['connected', 'Connected workspace', Workflow],
] as const satisfies readonly (readonly [Kind, string, typeof MessageSquare])[]
const tabType = 'application/x-relay-pane-tab'

function contains(node: Node, pane: string): boolean {
  return node.type === 'pane' ? node.id === pane : contains(node.first, pane) || contains(node.second, pane)
}

function tabIcon(kind: Kind) {
  return tabKinds.find(([value]) => value === kind)?.[2] ?? LayoutGrid
}

function NameDialog({
  request,
  layout,
  project,
  close,
  dispatch,
}: {
  request: NameRequest
  layout: Layout
  project: Project
  close: () => void
  dispatch: Props['dispatch']
}) {
  const [name, setName] = useState(request.type === 'rename' ? request.tab.title : '')
  const [attempted, setAttempted] = useState(false)
  const [submitted, setSubmitted] = useState<string>()
  const description = useId()
  const value = name.trim()
  const limit = request.type === 'rename' ? tabTitleLimit : projectNameLimit
  const problem = attempted || value.length > limit ? nameProblem(layout, request.type, value) : ''
  const current =
    request.type === 'rename' && project.id === request.project
      ? visibleTab(project, request.tab.id)
      : undefined
  const hidden = request.type === 'rename' && !current
  const changed = request.type === 'rename' && current && current.title !== request.tab.title
  const conflict = hidden
    ? 'This tab is no longer visible. Show it in the other window to retry, or copy your name before closing.'
    : changed
      ? `This tab is now named “${current.title}”. Choose Replace name to use your entry instead.`
      : ''
  const box = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const title = request.type === 'rename' ? 'Rename tab' : 'New project'
  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    input.current?.select()
    return () => dialog.close()
  }, [])
  // Dispatch queues the write. Keep the entry through a rejected or stale save.
  useLayoutEffect(() => {
    if (submitted && current?.title === submitted) close()
  }, [submitted, current, close])

  function submit(replace: boolean) {
    if (nameProblem(layout, request.type, value) || hidden || (changed && !replace)) {
      setAttempted(true)
      input.current?.focus()
      return
    }
    if (request.type === 'project') {
      dispatch({ type: 'project', name: value })
      return close()
    }
    if (!current || value === current.title) return close()
    setSubmitted(value)
    dispatch({ type: 'rename', tab: current.id, title: value, expectedTitle: current.title })
  }

  return (
    <dialog
      ref={box}
      className="pane-name-dialog"
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          submit(false)
        }}
      >
        <h2>{title}</h2>
        <label>
          {request.type === 'rename' ? 'Tab name' : 'Project name'}
          <input
            ref={input}
            value={name}
            onChange={(event) => {
              setSubmitted(undefined)
              setName(event.target.value)
            }}
            required
            aria-invalid={!!problem}
            aria-describedby={description}
          />
        </label>
        <p
          id={description}
          role={problem || conflict ? 'alert' : undefined}
          style={{ overflowWrap: 'anywhere' }}
        >
          {problem || conflict || `Up to ${limit} characters.`}
        </p>
        <div className="pane-name-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          {changed ? (
            <button key={current.title} type="button" className="btn primary" onClick={() => submit(true)}>
              Replace name
            </button>
          ) : (
            <button className="btn primary" disabled={hidden}>
              {request.type === 'rename' ? 'Rename' : 'Create project'}
            </button>
          )}
        </div>
      </form>
    </dialog>
  )
}

function ActionMenu({
  label,
  icon,
  actions,
  tab,
}: {
  label: string
  icon: ReactNode
  actions: PaneAction[]
  tab?: string
}) {
  const [opened, setOpened] = useState<{ tab?: string }>()
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!opened) return
    const menu = list.current!
    const anchor = trigger.current!
    // Another window may close or switch tabs while a move is focused or
    // pressed. Never carry that action over to the replacement tab.
    if (opened.tab !== tab) {
      setOpened(undefined)
      if (menu.contains(document.activeElement)) anchor.focus({ preventScroll: true })
      return
    }
    function place() {
      const { right, bottom, top } = anchor.getBoundingClientRect()
      const above = top - menu.offsetHeight - 4
      const below = bottom + 4
      const last = window.innerHeight - menu.offsetHeight - 8
      menu.style.left = Math.max(8, right - menu.offsetWidth) + 'px'
      menu.style.top = Math.max(8, below <= last ? below : above >= 8 ? above : last) + 'px'
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [opened, tab, actions])
  function close() {
    setOpened(undefined)
    trigger.current?.focus()
  }
  return (
    <div
      className="pane-action-menu"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpened(undefined)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && opened) {
          event.stopPropagation()
          close()
        }
      }}
    >
      <button
        ref={trigger}
        data-tab-actions={tab}
        type="button"
        aria-label={label}
        title={label}
        aria-expanded={!!opened}
        onClick={() => setOpened(opened ? undefined : { tab })}
      >
        {icon}
      </button>
      {opened && (
        <div ref={list} className="pane-action-list" role="group" aria-label={label}>
          {actions.map(({ label, run }) => (
            <button
              key={label}
              type="button"
              onClick={(event) => {
                close()
                run(event.detail === 0)
              }}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function projectLabels(projects: Project[]) {
  const keys = projects.map((project) => projectNameKey(project.name))
  return new Map(
    projects.map((project, index) => {
      const matches = projects.filter((_, i) => keys[i] === keys[index])
      // Keep the distinction visible even when a long name is truncated.
      const label =
        matches.length > 1
          ? `${matches.indexOf(project) + 1} of ${matches.length} · ${project.name}`
          : project.name
      return [project.id, label]
    }),
  )
}

// Native title hints need a pointer. Keep the full name available on keyboard
// focus without changing row heights under a subsequent pointer click.
function FocusTitle({ anchor }: { anchor: HTMLElement }) {
  const hint = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = hint.current!
    // Read after commit in case another window just renamed the focused tab.
    box.textContent = anchor.title
    function place() {
      const label = anchor.querySelector('span')
      box.hidden = !anchor.matches(':focus-visible') || !label || label.scrollWidth <= label.clientWidth
      if (box.hidden) return
      const { left, top, bottom, right } = anchor.getBoundingClientRect()
      const container = anchor.closest('.pane-sidebar, .pane-frame-tabs')!
      const area = container.getBoundingClientRect()
      if (bottom <= area.top || top >= area.bottom || right <= area.left || left >= area.right) {
        box.hidden = true
        return
      }
      const sidebar = container.matches('.pane-sidebar')
      const x = sidebar ? right + 8 : left
      const y = sidebar
        ? top
        : bottom + box.offsetHeight + 12 <= innerHeight
          ? bottom + 4
          : top - box.offsetHeight - 4
      box.style.left = Math.max(8, Math.min(x, innerWidth - box.offsetWidth - 8)) + 'px'
      box.style.top = Math.max(8, Math.min(y, innerHeight - box.offsetHeight - 8)) + 'px'
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  })
  return <div className="pane-focus-title" ref={hint} aria-hidden="true" />
}

function Sidebar({
  layout,
  labels,
  project,
  panes,
  dispatch,
  create,
}: {
  layout: Layout
  labels: Map<string, string>
  project: Project
  panes: Pane[]
  dispatch: FrameDispatch
  create: () => void
}) {
  return (
    <aside className="pane-sidebar" aria-label="Projects and open tabs" hidden={layout.collapsed}>
      <nav aria-label="Projects">
        <div className="pane-sidebar-heading">
          <h2>Projects</h2>
          <button type="button" aria-label="New project" title="New project" onClick={create}>
            <Plus size={15} />
          </button>
        </div>
        {layout.projects.map((item) => (
          <button
            key={item.id}
            type="button"
            title={labels.get(item.id)}
            aria-current={item.id === project.id ? 'page' : undefined}
            onClick={() => dispatch({ type: 'switch', project: item.id })}
          >
            <LayoutGrid size={15} aria-hidden="true" />
            <span>{labels.get(item.id)}</span>
          </button>
        ))}
      </nav>
      <nav aria-label="Open tabs">
        <div className="pane-sidebar-heading">
          <h2>Open tabs</h2>
        </div>
        {panes.flatMap((pane, index) =>
          pane.tabs.map((tab) => {
            const Icon = tabIcon(tab.kind)
            return (
              <button
                key={tab.id}
                type="button"
                title={tab.title}
                aria-description={panes.length > 1 ? 'Pane ' + (index + 1) : undefined}
                aria-current={project.focus === pane.id && pane.active === tab.id ? 'true' : undefined}
                onClick={() => dispatch({ type: 'activate', tab: tab.id })}
              >
                <Icon size={15} aria-hidden="true" />
                <span>{tab.title}</span>
                {panes.length > 1 && (
                  <small aria-hidden="true" title={'Pane ' + (index + 1)}>
                    {index + 1}
                  </small>
                )}
              </button>
            )
          }),
        )}
      </nav>
      {!!project.parked.length && (
        <nav aria-label="Closed tabs">
          <div className="pane-sidebar-heading">
            <h2>Closed tabs</h2>
          </div>
          {project.parked.map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-label={'Restore ' + tab.title}
              title={'Restore ' + tab.title}
              onClick={(event) => dispatch({ type: 'restore', tab: tab.id }, event.detail === 0)}
            >
              <span>{tab.title}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </button>
          ))}
        </nav>
      )}
    </aside>
  )
}

type TreeProps = Pick<Props, 'render' | 'popout'> & {
  dispatch: FrameDispatch
  project: Project
  panes: Pane[]
  rename: (tab: Tab) => void
}

// Keep the React parent and portal destination stable when a split replaces the
// pane's DOM. A hidden tool stays mounted off the document until it is closed.
function ToolPortal({
  tab,
  visible,
  render,
  work,
  resume,
}: Pick<Props, 'render'> & {
  tab: Tab
  visible: boolean
  work: RefObject<HTMLDivElement | null>
  resume: RefObject<HTMLElement | null>
}) {
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.className = 'pane-frame-tool-host'
    return element
  })
  const [opened, setOpened] = useState(false)
  useLayoutEffect(() => {
    if (!visible) {
      host.remove()
      return
    }
    const slot = work.current?.querySelector<HTMLElement>(`[data-tool-slot="${tab.id}"]`)
    if (!slot || slot === host.parentElement) return
    if (host.isConnected && 'moveBefore' in slot && typeof slot.moveBefore === 'function')
      slot.moveBefore(host, null)
    else slot.append(host)
    // Mount only after first attachment so tools can measure their contents
    // and unvisited dashboards don't start requests.
    if (!opened) setOpened(true)
    const target = resume.current
    if (target && host.contains(target) && document.activeElement === document.body)
      target.focus({ preventScroll: true })
  })
  useLayoutEffect(
    () => () => {
      if (host.contains(resume.current)) resume.current = null
      host.remove()
    },
    [host, resume],
  )
  return opened && createPortal(render(tab, visible), host)
}

function TabPane({ pane, project, panes, dispatch, render, popout, rename }: TreeProps & { pane: Pane }) {
  const active = pane.tabs.find((tab) => tab.id === pane.active)
  const focused = pane.id === project.focus
  const visible = !project.maximized || project.maximized === pane.id
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tabs = strip.current!
    const selected = tabs.querySelector<HTMLElement>('[data-selected]')
    if (!visible || !selected) return
    // Reveal the whole tab, including its close button, without scrolling the
    // workspace or moving focus away from the editor or sidebar.
    const reveal = () => {
      const { left, right } = tabs.getBoundingClientRect()
      const box = selected.getBoundingClientRect()
      if (box.left < left) tabs.scrollLeft += Math.floor(box.left - left)
      else if (box.right > right) tabs.scrollLeft += Math.ceil(box.right - right)
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(tabs)
    observer.observe(selected)
    return () => observer.disconnect()
  }, [visible, pane.active, pane.tabs])
  const name = 'Pane ' + (panes.indexOf(pane) + 1)
  const add = tabKinds.map(([kind, label]) => ({
    label,
    run: (keyboard: boolean) => dispatch({ type: 'add', pane: pane.id, kind }, keyboard),
  }))
  const move = active
    ? panes.flatMap((target, index) =>
        target === pane
          ? []
          : [
              {
                label: `Move to pane ${index + 1} · ${target.tabs.find((tab) => tab.id === target.active)?.title ?? 'Empty pane'}`,
                run: (keyboard: boolean) =>
                  dispatch({ type: 'move', tab: active.id, pane: target.id }, keyboard),
              },
            ],
      )
    : []
  const actions =
    active && active.kind !== 'workspace'
      ? [{ label: 'Rename tab', run: () => rename(active) }, ...move]
      : move

  return (
    <section
      className="pane-frame-pane"
      aria-label={name}
      data-frame-pane={pane.id}
      data-focused={focused || undefined}
      hidden={!visible}
    >
      <div className="pane-frame-toolbar">
        <div className="pane-frame-tabs" ref={strip} role="tablist" aria-label={name + ' tabs'}>
          {pane.tabs.map((tab, index) => {
            const Icon = tabIcon(tab.kind)
            const selected = tab.id === pane.active
            return (
              <div
                key={tab.id}
                className="pane-frame-tab"
                role="presentation"
                data-selected={selected || undefined}
              >
                <button
                  id={'pane-tab-' + tab.id}
                  role="tab"
                  type="button"
                  aria-selected={selected}
                  aria-controls={'pane-content-' + pane.id}
                  tabIndex={selected ? 0 : -1}
                  title={tab.title}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData(tabType, tab.id)
                    event.dataTransfer.effectAllowed = 'move'
                  }}
                  onClick={() => dispatch({ type: 'activate', tab: tab.id })}
                  onKeyDown={(event) => {
                    const count = pane.tabs.length
                    const next =
                      event.key === 'ArrowRight'
                        ? (index + 1) % count
                        : event.key === 'ArrowLeft'
                          ? (index + count - 1) % count
                          : event.key === 'Home'
                            ? 0
                            : event.key === 'End'
                              ? count - 1
                              : index
                    if (next === index) return
                    event.preventDefault()
                    const target = pane.tabs[next]
                    dispatch({ type: 'activate', tab: target.id })
                    document.getElementById('pane-tab-' + target.id)?.focus()
                  }}
                >
                  <Icon size={14} aria-hidden="true" />
                  <span>{tab.title}</span>
                </button>
                {tab.kind !== 'workspace' && (
                  <button
                    className="pane-close-tab"
                    type="button"
                    tabIndex={selected ? 0 : -1}
                    aria-label={'Close ' + tab.title}
                    title={'Close ' + tab.title}
                    onClick={(event) => dispatch({ type: 'close', tab: tab.id }, event.detail === 0)}
                  >
                    <X size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <div className="pane-frame-tools" role="group" aria-label={name + ' controls'}>
          <ActionMenu label="Open tab" icon={<Plus size={16} aria-hidden="true" />} actions={add} />
          <button
            type="button"
            aria-label="Split right"
            title="Split right"
            onClick={(event) =>
              dispatch({ type: 'split', pane: pane.id, axis: 'row', kind: 'chat' }, event.detail === 0)
            }
          >
            <Columns2 size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Split below"
            title="Split below"
            onClick={(event) =>
              dispatch({ type: 'split', pane: pane.id, axis: 'column', kind: 'chat' }, event.detail === 0)
            }
          >
            <Rows2 size={15} aria-hidden="true" />
          </button>
          {panes.length > 1 && (
            <button
              type="button"
              aria-label={project.maximized ? 'Restore panes' : 'Maximize pane'}
              title={project.maximized ? 'Restore panes' : 'Maximize pane'}
              onClick={() => dispatch({ type: 'maximize', pane: pane.id })}
            >
              {project.maximized ? (
                <Minimize2 size={15} aria-hidden="true" />
              ) : (
                <Maximize2 size={15} aria-hidden="true" />
              )}
            </button>
          )}
          {active && active.kind !== 'workspace' && (
            <button
              type="button"
              aria-label={'Pop out ' + active.title}
              title="Open in a separate window"
              onClick={() => popout(active)}
            >
              <ExternalLink size={15} aria-hidden="true" />
            </button>
          )}
          {!!actions.length && (
            <ActionMenu
              label="Tab actions"
              tab={active?.id}
              icon={<MoreHorizontal size={17} aria-hidden="true" />}
              actions={actions}
            />
          )}
        </div>
      </div>
      <div
        className="pane-frame-content"
        id={'pane-content-' + pane.id}
        data-pane-id={pane.id}
        data-tool-slot={visible && active?.kind !== 'workspace' ? active?.id : undefined}
        role={active ? 'tabpanel' : undefined}
        aria-labelledby={active && 'pane-tab-' + active.id}
      >
        {!active && <p className="pane-frame-empty">No open tabs</p>}
        {visible && active?.kind === 'workspace' && render(active, visible)}
      </div>
    </section>
  )
}

const minRatio = 0.15
const maxRatio = 0.85
const clampRatio = (ratio: number) => Math.max(minRatio, Math.min(maxRatio, ratio))

// Reserve space for every nested pane along this axis. If even the minimums
// won't fit, share the available space proportionally. Saved ratios stay intact
// so widening a window or collapsing the sidebar restores the requested split.
const divider = 7
function minimum(node: Node, axis: Split['axis']): number {
  if (node.type === 'pane') {
    if (axis === 'column') return 220
    return node.tabs.some((tab) => tab.kind === 'workspace') ? 324 : 224
  }
  const first = minimum(node.first, axis)
  const second = minimum(node.second, axis)
  return node.axis === axis ? first + second + divider : Math.max(first, second)
}

function tracks(node: Split, ratio: number) {
  const first = minimum(node.first, node.axis)
  const second = minimum(node.second, node.axis)
  const track = (size: number, share: number) => {
    // Leave a little travel for the divider even when the panes are tight.
    const compact = 0.9 * (size / (first + second)) + 0.1 * share
    return `minmax(min(${size}px, calc((100% - ${divider}px) * ${compact})), ${share * 100}fr)`
  }
  return `${track(first, ratio)} ${divider}px ${track(second, 1 - ratio)}`
}

function SplitFrame({ node, ...props }: TreeProps & { node: Split }) {
  const [preview, setPreview] = useState<number>()
  const start = useRef<{ pointer: number; at: number; ratio: number; span: number } | null>(null)
  const row = node.axis === 'row'
  const ratio = preview ?? node.ratio
  const maximized = props.project.maximized
  const firstVisible = !maximized || contains(node.first, maximized)
  const secondVisible = !maximized || contains(node.second, maximized)
  const shares = maximized ? 'minmax(0, 1fr)' : tracks(node, ratio)
  const change = (next: number) => {
    const value = clampRatio(next)
    if (Math.abs(value - node.ratio) > 0.0001)
      props.dispatch({ type: 'resize', split: node.id, ratio: value })
  }
  function clear() {
    start.current = null
    setPreview(undefined)
  }
  return (
    <div
      className="pane-frame-split"
      data-axis={node.axis}
      style={row ? { gridTemplateColumns: shares } : { gridTemplateRows: shares }}
    >
      <div id={'pane-split-first-' + node.id} className="pane-frame-branch" hidden={!firstVisible}>
        <PaneTree node={node.first} {...props} />
      </div>
      {!maximized && (
        <div
          className="pane-frame-resize"
          role="separator"
          tabIndex={0}
          aria-label={row ? 'Resize side-by-side panes' : 'Resize stacked panes'}
          aria-controls={'pane-split-first-' + node.id}
          aria-orientation={row ? 'vertical' : 'horizontal'}
          aria-valuemin={15}
          aria-valuemax={85}
          aria-valuenow={Math.round(ratio * 100)}
          onPointerDown={(event) => {
            if (event.button !== 0 || start.current) return
            const grip = event.currentTarget
            const area = grip.parentElement!.getBoundingClientRect()
            const separator = grip.getBoundingClientRect()
            const span = row ? area.width - separator.width : area.height - separator.height
            if (span <= 0) return
            grip.setPointerCapture(event.pointerId)
            start.current = { pointer: event.pointerId, at: row ? event.clientX : event.clientY, ratio, span }
          }}
          onPointerMove={(event) => {
            const drag = start.current
            if (drag?.pointer === event.pointerId)
              setPreview(
                clampRatio(drag.ratio + ((row ? event.clientX : event.clientY) - drag.at) / drag.span),
              )
          }}
          onPointerUp={(event) => {
            const drag = start.current
            if (drag?.pointer !== event.pointerId) return
            change(drag.ratio + ((row ? event.clientX : event.clientY) - drag.at) / drag.span)
            clear()
          }}
          onPointerCancel={clear}
          onLostPointerCapture={clear}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 0.1 : 0.05
            const key = event.key
            const next =
              key === 'Home'
                ? minRatio
                : key === 'End'
                  ? maxRatio
                  : key === (row ? 'ArrowLeft' : 'ArrowUp')
                    ? ratio - step
                    : key === (row ? 'ArrowRight' : 'ArrowDown')
                      ? ratio + step
                      : null
            if (next === null) return
            event.preventDefault()
            change(next)
          }}
        />
      )}
      <div className="pane-frame-branch" hidden={!secondVisible}>
        <PaneTree node={node.second} {...props} />
      </div>
    </div>
  )
}

function PaneTree({ node, ...props }: TreeProps & { node: Node }) {
  return node.type === 'pane' ? <TabPane pane={node} {...props} /> : <SplitFrame node={node} {...props} />
}

export default function PaneFrame({
  layout,
  dispatch,
  render,
  popout,
  exit,
  review,
  utilities,
  spaceMenu,
}: Props) {
  const project = layout.projects.find(({ id }) => id === layout.current)
  const [naming, setNaming] = useState<NameRequest>()
  const [titleAnchor, setTitleAnchor] = useState<HTMLElement>()
  const work = useRef<HTMLDivElement>(null)
  const resume = useRef<HTMLElement | null>(null)
  const pendingFocus = useRef<FocusRequest | undefined>(undefined)
  const opening = useRef(true)
  const perform: FrameDispatch = (command, keyboard) => {
    if (
      !keyboard ||
      !project ||
      (command.type !== 'move' &&
        command.type !== 'close' &&
        command.type !== 'restore' &&
        command.type !== 'add' &&
        command.type !== 'split')
    )
      return dispatch(command)
    const request: FocusRequest =
      command.type === 'split' || command.type === 'add'
        ? { action: command.type, project: project.id }
        : {
            action: command.type,
            project: project.id,
            pane: command.type === 'move' ? command.pane : project.focus,
            tab: command.tab,
          }
    pendingFocus.current = request
    dispatch(command, (saved) => {
      request.saved = saved
    })
  }

  // A matching tab in a broadcast or a later restore isn't acknowledgement of
  // this window's command. Only follow its exact committed layout.
  useLayoutEffect(() => {
    // Resume the saved editor once, before an empty Today chat can claim
    // the first keystroke. Never follow later focus changes from other windows.
    if (opening.current) {
      opening.current = false
      if (project && document.activeElement === document.body && !document.querySelector('dialog[open]')) {
        const pane = allPanes(project.root).find((item) => item.id === project.focus)
        const tab = pane && visibleTab(project, pane.active)
        if (pane && (tab?.kind === 'chat' || tab?.kind === 'document'))
          pendingFocus.current = {
            action: 'restore',
            project: project.id,
            pane: pane.id,
            tab: tab.id,
            saved: layout,
          }
      }
    }
    const request = pendingFocus.current
    if (!request) return
    // Focusing a control can queue its own write just before activation.
    // Wait for this command's acknowledgement while still in this project.
    if (!request.saved && request.project === project?.id) return
    if (request.saved !== layout || request.project !== project?.id) {
      pendingFocus.current = undefined
      return
    }
    const pane = allPanes(project.root).find((item) => item.id === project.focus)
    if (
      !pane ||
      ((request.action === 'move' || request.action === 'restore') &&
        (pane.id !== request.pane || pane.active !== request.tab))
    )
      return
    const region = work.current?.querySelector<HTMLElement>(`[data-frame-pane="${pane.id}"]`)
    if (!region || region.hidden) return
    const selected = region.querySelector<HTMLElement>(`[id="pane-tab-${pane.active}"][aria-selected="true"]`)
    const tab = pane.tabs.find((item) => item.id === pane.active)
    if (
      (request.action === 'restore' || request.action === 'split' || request.action === 'add') &&
      (tab?.kind === 'document' || tab?.kind === 'chat')
    ) {
      // The portal mounts in a second layout pass. Let React finish that
      // commit without waiting for an animation frame to deliver focus.
      queueMicrotask(() => {
        if (pendingFocus.current !== request || !region.isConnected) return
        pendingFocus.current = undefined
        const editor = region.querySelector<HTMLTextAreaElement>(`[data-tool-slot="${pane.active}"] textarea`)
        if (!editor) return selected?.focus()
        editor.setSelectionRange(editor.value.length, editor.value.length)
        editor.focus()
      })
      return
    }
    pendingFocus.current = undefined
    // Follow the moved menu so Tab reaches the same draft in its new pane.
    const menu =
      request.action === 'move' && region.querySelector<HTMLElement>(`[data-tab-actions="${request.tab}"]`)
    const target = menu || selected || region.querySelector<HTMLElement>('.pane-frame-tools button')
    target?.focus()
  }, [layout, project])

  useLayoutEffect(() => {
    function cancelFocus() {
      pendingFocus.current = undefined
    }
    function remember(event: FocusEvent) {
      cancelFocus()
      const target = event.target
      resume.current =
        target instanceof HTMLElement &&
        work.current?.contains(target) &&
        target.closest('.pane-frame-tool-host')
          ? target
          : null
    }
    document.addEventListener('focusin', remember)
    document.addEventListener('keydown', cancelFocus, true)
    document.addEventListener('pointerdown', cancelFocus, true)
    window.addEventListener('blur', cancelFocus)
    return () => {
      document.removeEventListener('focusin', remember)
      document.removeEventListener('keydown', cancelFocus, true)
      document.removeEventListener('pointerdown', cancelFocus, true)
      window.removeEventListener('blur', cancelFocus)
    }
  }, [])
  function paneAt(target: EventTarget | null) {
    if (!(target instanceof Element)) return
    return target.closest<HTMLElement>('[data-frame-pane]')?.dataset.framePane
  }

  // The live workspace is positioned over its slot to preserve editor state.
  // Its events never bubble through the frame. Route only Relay tab drags,
  // before an editor or a board can handle the drop as new content.
  useLayoutEffect(() => {
    if (!project) return
    function route(event: DragEvent) {
      const { target, dataTransfer } = event
      const root = work.current
      if (!root || !(target instanceof Element) || !dataTransfer?.types.includes(tabType)) return
      const slot = root.contains(target)
        ? target
        : target.closest('[data-workspace-host][data-slotted]:not([hidden],[inert])') &&
          root.querySelector('[data-workspace-slot]')
      if (!slot || target.closest('dialog, [inert]')) return
      const pane = paneAt(slot)
      if (!pane) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type === 'dragover') {
        dataTransfer.dropEffect = 'move'
        return
      }
      const tab = dataTransfer.getData(tabType)
      if (
        tab &&
        project &&
        allPanes(project.root).some(
          (owner) => owner.id !== pane && owner.tabs.some((item) => item.id === tab),
        )
      )
        dispatch({ type: 'move', tab, pane })
    }
    document.addEventListener('dragover', route, true)
    document.addEventListener('drop', route, true)
    return () => {
      document.removeEventListener('dragover', route, true)
      document.removeEventListener('drop', route, true)
    }
  }, [project, dispatch])

  if (!project) return null
  const panes = allPanes(project.root)
  const labels = projectLabels(layout.projects)
  function focus(target: EventTarget) {
    const pane = paneAt(target)
    if (pane && project?.focus !== pane) dispatch({ type: 'focus', pane })
  }
  // Portal events bubble to the frame, bypassing their physical pane in React.
  return (
    <div
      className="pane-frame"
      data-sidebar-collapsed={layout.collapsed || undefined}
      onFocusCapture={(event) => {
        if (resume.current !== event.target) focus(event.target)
        if (
          event.target.matches(
            '.pane-sidebar nav > button:focus-visible, .pane-frame-tab [role="tab"]:focus-visible',
          )
        )
          setTitleAnchor(event.target)
      }}
      onBlurCapture={() => setTitleAnchor(undefined)}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') setTitleAnchor(undefined)
      }}
      onPointerDown={(event) => {
        setTitleAnchor(undefined)
        if (!(event.target as Element).closest('button, input, textarea, select, a')) focus(event.target)
      }}
    >
      <div className="pane-frame-top">
        <button
          type="button"
          className="pane-sidebar-toggle"
          aria-label={layout.collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          title={layout.collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!layout.collapsed}
          onClick={() => dispatch({ type: 'sidebar' })}
        >
          {layout.collapsed ? (
            <PanelLeftOpen size={18} aria-hidden="true" />
          ) : (
            <PanelLeftClose size={18} aria-hidden="true" />
          )}
        </button>
        {spaceMenu}
        <strong title={labels.get(project.id)}>{labels.get(project.id)}</strong>
        <div className="pane-frame-top-actions">
          {utilities}
          <button type="button" className="btn" onClick={review}>
            <Sparkles size={15} aria-hidden="true" />
            Ask across panes
          </button>
          <button type="button" className="btn" onClick={exit}>
            <ArrowLeft size={15} aria-hidden="true" />
            Return to workspace
          </button>
        </div>
      </div>
      <Sidebar
        layout={layout}
        labels={labels}
        project={project}
        panes={panes}
        dispatch={perform}
        create={() => setNaming({ type: 'project' })}
      />
      {titleAnchor && <FocusTitle anchor={titleAnchor} />}
      <div className="pane-frame-work" key={project.id} ref={work}>
        <PaneTree
          node={project.root}
          project={project}
          panes={panes}
          dispatch={perform}
          render={render}
          popout={popout}
          rename={(tab) => setNaming({ type: 'rename', tab, project: project.id })}
        />
      </div>
      {layout.projects.flatMap((owner) =>
        allPanes(owner.root).flatMap((pane) =>
          pane.tabs.map((tab) =>
            tab.kind === 'workspace' ? null : (
              <ToolPortal
                key={tab.id}
                work={work}
                resume={resume}
                render={render}
                tab={tab}
                visible={
                  owner === project &&
                  tab.id === pane.active &&
                  (!owner.maximized || owner.maximized === pane.id)
                }
              />
            ),
          ),
        ),
      )}
      {naming && (
        <NameDialog
          request={naming}
          layout={layout}
          project={project}
          dispatch={dispatch}
          close={() => setNaming(undefined)}
        />
      )}
    </div>
  )
}
