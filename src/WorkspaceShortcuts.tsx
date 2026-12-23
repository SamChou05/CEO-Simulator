import { useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  Activity,
  Check,
  FolderPlus,
  Inbox,
  LayoutGrid,
  List,
  ListChecks,
  MessagesSquare,
  PanelLeft,
  PanelRight,
  PanelsTopLeft,
  Pencil,
  Plus,
  Settings,
  SlidersHorizontal,
  Star,
  UserPlus,
  Workflow,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react'
import { bindings, shortcut, displayKey, type Command, type WorkspacePrefs } from './preferences'
import { shortcutLimit } from './preferenceChanges'
import { catalog } from './projectToolCatalog'
import { useLayoutLibrary, type Layout } from './workspaceLayoutsStore'
import type { Project } from './types'
import './workspace-shortcuts.css'

type Target = Command | Layout
export type LaunchShortcut = (project: Project, action: Target) => void
type Item = { id: string; name: string; icon: LucideIcon; target: Target }
type Props = {
  project: Project
  ui: WorkspacePrefs
  launch: LaunchShortcut
  edit?: (active: boolean) => void
  editing?: boolean
}

// Keep stored IDs inert. Only existing commands with a predictable destination
// and the current library's named layouts become selectable actions.
const allowed: [Command, LucideIcon?][] = [
  ['files'],
  ['terminal'],
  ['git'],
  ['preview'],
  ['github'],
  ['message', MessagesSquare],
  ['task', Plus],
  ['agent', UserPlus],
  ['teams'],
  ['missions'],
  ['brief'],
  ['discover'],
  ['usage'],
  ['attention'],
  ['map', Workflow],
  ['list', List],
  ['tasks', ListChecks],
  ['messages', MessagesSquare],
  ['activity', Activity],
  ['inbox', Inbox],
  ['overview', LayoutGrid],
  ['focus'],
  ['sidebar', PanelLeft],
  ['feed', PanelRight],
  ['theme'],
  ['workspace', SlidersHorizontal],
  ['settings', Settings],
  ['repo', FolderPlus],
]
const actions: Item[] = allowed.map(([id, icon]) => {
  const tool = catalog.find((item) => item.id === id)
  return { id, name: tool?.name ?? bindings[id][0], icon: tool?.icon ?? icon ?? Zap, target: id }
})

function label(item: Item) {
  return typeof item.target === 'string' ? item.name : item.name + ' layout'
}

export function WorkspaceShortcuts({ project, ui, launch, edit, editing }: Props) {
  const { layouts } = useLayoutLibrary()
  const all = useMemo(
    () => [
      ...actions,
      ...(layouts ?? []).map((target) => ({
        id: 'layout:' + target.id,
        name: target.name,
        icon: PanelsTopLeft,
        target,
      })),
    ],
    [layouts],
  )
  const [query, setQuery] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const stored = ui.prefs.projectViews[project.id]?.shortcuts
  const items = [...new Set(stored)]
    .flatMap((id) => all.find((item) => item.id === id) ?? [])
    .slice(0, shortcutLimit)
  if (!edit && !items.length) return null
  const keys = (item: Item) =>
    typeof item.target === 'string' ? displayKey(shortcut(ui.prefs, item.target)) : 'Layout'
  function change(next: Item[], refocus = false) {
    ui.view(project.id, { shortcuts: next.map((item) => item.id) })
    if (refocus) {
      setQuery('')
      input.current?.focus()
    }
  }
  function move(from: number, to: number) {
    if (!items[to]) return
    const next = [...items]
    next.splice(to, 0, ...next.splice(from, 1))
    change(next)
  }
  function finish() {
    setQuery('')
    edit?.(false)
    toggle.current?.focus()
  }
  const full = items.length >= shortcutLimit
  const available =
    editing &&
    all.filter((item) => {
      if (items.includes(item)) return false
      const text = typeof item.target === 'string' ? bindings[item.target][0] + ' ' + item.id : 'saved layout'
      return (item.name + ' ' + text).toLowerCase().includes(query.trim().toLowerCase())
    })
  return (
    <section
      className={edit ? 'ws-tools' : 'ws-bar'}
      aria-label="Workspace shortcuts"
      onKeyDown={(e) => {
        if (
          (e.nativeEvent.isComposing || e.repeat) &&
          (e.key === 'Enter' || e.key === ' ') &&
          e.target instanceof HTMLButtonElement
        )
          e.preventDefault()
        if (editing && e.key === 'Escape' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          finish()
        }
      }}
    >
      <div className="ws-row">
        <strong>
          <Star size={13} />
          Shortcuts
        </strong>
        {edit && !editing && !items.length && <small>Pin tools, commands and saved layouts</small>}
        {editing ? (
          <small role="status">
            {items.length} of {shortcutLimit}
          </small>
        ) : (
          items.map((item) => (
            <button
              type="button"
              key={item.id}
              className="ws-action"
              aria-label={label(item) + ' shortcut'}
              aria-description={keys(item) || undefined}
              title={[item.name, keys(item)].filter(Boolean).join(' · ')}
              onClick={() => launch(project, item.target)}
            >
              <item.icon size={14} />
              <bdi>{item.name}</bdi>
            </button>
          ))
        )}
        {edit && (
          <button
            type="button"
            ref={toggle}
            className="ws-edit"
            aria-expanded={!!editing}
            onClick={() => (editing ? finish() : edit(true))}
          >
            {editing ? <Check size={14} /> : <Pencil size={13} />}
            {editing ? 'Done' : 'Edit shortcuts'}
          </button>
        )}
      </div>
      {editing && available && (
        <div className="ws-editor">
          <small>
            Choose up to four shortcuts for this project. On small screens, use them here in Project tools.
          </small>
          {items.map((item, i) => (
            <div className="ws-item" key={item.id}>
              <item.icon size={15} />
              <bdi title={label(item)}>{item.name}</bdi>
              <kbd>{keys(item)}</kbd>
              <button
                type="button"
                className="icon-btn"
                aria-label={'Move ' + label(item) + ' up'}
                aria-disabled={!i}
                onClick={() => move(i, i - 1)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={'Move ' + label(item) + ' down'}
                aria-disabled={i === items.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDown size={14} />
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={'Remove ' + label(item) + ' shortcut'}
                onClick={() =>
                  change(
                    items.filter((other) => other !== item),
                    true,
                  )
                }
              >
                <X size={15} />
              </button>
            </div>
          ))}
          <input
            autoFocus
            ref={input}
            aria-label="Find shortcuts"
            placeholder="Find tools, commands or saved layouts…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {full ? (
            <small>Remove a shortcut to add another.</small>
          ) : available.length ? (
            <div className="ws-choices">
              {available.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className="ws-item"
                  aria-label={'Pin ' + label(item) + ' shortcut'}
                  title={label(item)}
                  onClick={() => change([...items, item], true)}
                >
                  <item.icon size={15} />
                  <bdi>{item.name}</bdi>
                  <kbd>{keys(item)}</kbd>
                  <Plus size={14} />
                </button>
              ))}
            </div>
          ) : (
            <small>No more matching shortcuts.</small>
          )}
        </div>
      )}
    </section>
  )
}
