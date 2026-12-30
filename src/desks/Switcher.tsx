import {
  Activity,
  BookOpen,
  Plug,
  Settings2,
  Columns2,
  Plus,
  PanelsTopLeft,
  CalendarCheck2,
  Check,
  ChevronsUpDown,
  Clapperboard,
  CodeXml,
  ListChecks,
} from 'lucide-react'
import { OpenPanes } from '../panes/entry'
import { useContext, useRef, useState, useEffect, useLayoutEffect } from 'react'
import { deskRequest } from './data'
import { onDemand } from '../onDemand'
import { PanelBoundary } from '../PanelBoundary'
import { deskNames, type Destination, type CustomSpace } from './types'
import './switcher.css'

// A destination may mount after a lazy import. Carry keyboard focus to
// its active navigation control instead of leaving focus on the document.
let keyboardDestination: Destination | undefined
function useDestinationFocus(destination: Destination) {
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (keyboardDestination === destination && ref.current) {
      keyboardDestination = undefined
      ref.current.focus()
    }
  }, [destination])
  return ref
}

const Integrations = onDemand(() => import('../integrations/Integrations'), 'Opening integrations…')
const Memory = onDemand(() => import('../memory/Memory'), 'Opening memory…')
const Traces = onDemand(() => import('../memory/Traces'), 'Opening run traces…')
const WorkspaceTools = onDemand(() => import('./WorkspaceTools'), 'Opening tools…')
const icons = { coding: CodeXml, content: Clapperboard, operations: ListChecks, today: CalendarCheck2 }
export function SpaceIcon({ name }: { name: Destination }) {
  const Icon = Object.hasOwn(icons, name) ? icons[name as keyof typeof icons] : PanelsTopLeft
  return (
    <span className={'space-icon space-' + (Icon === PanelsTopLeft ? 'custom' : name)}>
      <Icon size={16} />
    </span>
  )
}
export type Navigation = {
  select: (d: Destination) => void
  customSpaces?: CustomSpace[]
  refreshSnapshot: () => Promise<boolean>
}
export function Destinations({
  active,
  select,
  customSpaces = [],
  refreshSnapshot,
}: Navigation & { active: Destination }) {
  const openPanes = useContext(OpenPanes)
  const current = useDestinationFocus(active)
  const [tools, manage] = useState(false)
  const [integrations, showIntegrations] = useState(false)
  const integrationTrigger = useRef<HTMLButtonElement>(null)
  const [memory, showMemory] = useState(false)
  const memoryTrigger = useRef<HTMLButtonElement>(null)
  const [traces, showTraces] = useState(false)
  const traceTrigger = useRef<HTMLButtonElement>(null)
  function closeTraces() {
    showTraces(false)
    traceTrigger.current?.focus()
  }
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    manage(false)
    trigger.current?.focus()
  }
  const [adding, add] = useState(false)
  const [name, edit] = useState('')
  const [error, fail] = useState('')
  const [pending, wait] = useState(false)
  const id = useRef('')
  async function create() {
    if (pending || !name.trim()) return
    wait(true)
    fail('')
    try {
      id.current ||= 'custom-' + crypto.randomUUID()
      const { result } = await deskRequest('/spaces', { name: name.trim(), id: id.current })
      if (result?.id !== id.current || !(await refreshSnapshot()))
        throw new Error('Could not confirm the workspace. Retry to check.')
      id.current = ''
      edit('')
      add(false)
      select(result.id)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Unable to create workspace.')
    } finally {
      wait(false)
    }
  }
  const links: { id: Destination; name: string }[] = [
    ...(['today', 'coding', 'content', 'operations'] as const).map((id) => ({ id, name: deskNames[id] })),
    ...customSpaces,
  ]

  return (
    <div className="space-links" role="group" aria-label="Workspaces">
      {links.map(({ id: d, name }) => (
        <button
          key={d}
          ref={d === active ? current : undefined}
          type="button"
          aria-current={d === active ? 'page' : undefined}
          onClick={(e) => {
            keyboardDestination = e.detail === 0 && d !== active ? d : undefined
            select(d)
          }}
        >
          <SpaceIcon name={d} />
          <span className="space-name">{name}</span>
          {d === active && <Check size={15} />}
        </button>
      ))}
      {openPanes && (
        <button type="button" onClick={openPanes} title="Open panes (⌘⇧\ or Ctrl+Shift+\)">
          <span className="space-icon">
            <Columns2 size={16} />
          </span>
          Open panes
        </button>
      )}
      <button
        ref={integrationTrigger}
        type="button"
        aria-haspopup="dialog"
        onClick={() => showIntegrations(true)}
      >
        <span className="space-icon">
          <Plug size={16} />
        </span>
        Integrations
      </button>
      {integrations && (
        <Integrations
          key={active}
          space={active}
          close={() => {
            showIntegrations(false)
            integrationTrigger.current?.focus()
          }}
        />
      )}
      <button ref={memoryTrigger} type="button" aria-haspopup="dialog" onClick={() => showMemory(true)}>
        <span className="space-icon">
          <BookOpen size={16} />
        </span>
        Memory
      </button>
      {memory && (
        <Memory
          space={active}
          close={() => {
            showMemory(false)
            memoryTrigger.current?.focus()
          }}
        />
      )}
      <button ref={traceTrigger} type="button" aria-haspopup="dialog" onClick={() => showTraces(true)}>
        <span className="space-icon">
          <Activity size={16} />
        </span>
        Run traces
      </button>
      {traces && (
        <PanelBoundary close={closeTraces}>
          <Traces
            key={active}
            space={active}
            name={links.find((link) => link.id === active)?.name ?? 'This workspace'}
            close={closeTraces}
          />
        </PanelBoundary>
      )}
      {adding ? (
        <form
          className="space-create"
          onSubmit={(e) => {
            e.preventDefault()
            void create()
          }}
        >
          <input
            aria-label="Workspace name"
            autoFocus
            value={name}
            required
            maxLength={48}
            placeholder="Workspace name"
            disabled={pending}
            onChange={(e) => {
              edit(e.target.value)
              fail('')
            }}
          />
          {error && <small role="alert">{error}</small>}
          <div>
            <button type="button" disabled={pending} onClick={() => add(false)}>
              Cancel
            </button>
            <button className="btn primary" type="submit" disabled={pending || !name.trim()}>
              Create
            </button>
          </div>
        </form>
      ) : (
        <div className="space-actions">
          <button type="button" className="space-new" onClick={() => add(true)}>
            <span className="space-icon">
              <Plus size={15} />
            </span>{' '}
            New workspace
          </button>
          {!customSpaces.some((s) => s.id === active && s.routine) && (
            <button
              type="button"
              ref={trigger}
              className="space-tools-trigger"
              title="Workspace tools"
              aria-label="Workspace tools"
              aria-haspopup="dialog"
              onClick={() => manage(true)}
            >
              <span>
                <Settings2 size={16} />
              </span>
            </button>
          )}
        </div>
      )}
      {tools && (
        <PanelBoundary close={close}>
          <WorkspaceTools
            space={active}
            name={links.find((d) => d.id === active)?.name ?? 'Workspace'}
            close={close}
          />
        </PanelBoundary>
      )}
    </div>
  )
}
export function Switcher({ select, ...rest }: Navigation) {
  const [open, set] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const toggle = useDestinationFocus('coding')
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (
        e.target instanceof Element &&
        e.target.closest('dialog.workspace-tools,dialog.memory-dialog,dialog.mcp-dialog')
      )
        return
      if (!host.current?.contains(e.target as Node)) set(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open])
  return (
    <div
      className="space-switch"
      ref={host}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation()
          e.preventDefault()
          set(false)
          toggle.current?.focus()
        }
      }}
    >
      <button
        type="button"
        className="space-trigger"
        ref={toggle}
        aria-label="Switch workspace"
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        <img src="/relay.svg" alt="" width={30} height={30} />
        <span>
          Relay<small>Coding</small>
        </span>
        <ChevronsUpDown size={15} />
      </button>
      {open && (
        <div className="space-menu">
          <Destinations
            {...rest}
            active="coding"
            select={(d) => {
              set(false)
              toggle.current?.focus()
              if (d !== 'coding') select(d)
            }}
          />
        </div>
      )}
    </div>
  )
}
