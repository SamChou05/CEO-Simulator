import { useFrontend } from '../frontends/useFrontend'
import { useDesignerBook, useDesignerSlot } from '../frontends/designerBook'
import {
  createContext,
  useContext,
  useMemo,
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  Suspense,
  lazy,
  Component,
  type ReactNode,
} from 'react'
import { readValues, retainValues, type ComponentSource, type Values } from './componentData'
import { declarations, validDesign, surfaces, deskSurfaces, shortcuts } from '../../server/design-spec.mjs'
import { useLocalText, readLocalText } from '../localDrafts'
import { readLayoutDraft, type LayoutDraft } from './layoutDraft'
import type { Command } from '../preferences'
import type { Account, Project } from '../types'
import './design.css'

type Item = { kind: string; label: string; css: string }
type Location = 'workspace' | 'sidebar' | 'chat' | 'abovePrompt'
export type Design = {
  components?: ComponentSource[]
  name: string
  summary: string
  rules: { target: keyof typeof surfaces | keyof typeof deskSurfaces; css: string }[]
  panels: { location: Location; css: string; items: Item[] }[]
}
const historyLimit = 5
type Revision = { current: Design | null; data?: Values; savedAt?: number }
type Stored = Revision & { history: Revision[] }
type Preview = {
  design: Design
  definition: string
  original: string
  data: Values
  resetsData: boolean
  scope: string
  rebased?: true
}

function read(raw: string, space?: string): Stored {
  const revision = (value: Partial<Revision>): Revision | undefined => {
    if (value?.current === null || (value?.current && validDesign(value.current, space)))
      return {
        current: value.current,
        data: readValues(value.data),
        savedAt:
          typeof value.savedAt === 'number' && Number.isFinite(new Date(value.savedAt).getTime())
            ? value.savedAt
            : undefined,
      }
  }
  try {
    const saved = JSON.parse(raw)
    const active = revision(saved)
    if (active) {
      // Existing Coding installations keep their current design, undo point
      // and project data on the first write after upgrading.
      const earlier = Array.isArray(saved.history)
        ? saved.history.slice(0, historyLimit)
        : [{ current: saved.previous, data: saved.previousData }]
      return { ...active, history: earlier.map(revision).filter(Boolean) }
    }
  } catch {}
  return { current: null, history: [] }
}

type Status = 'pending' | 'error'
export function useWorkspaceDesign(space?: string, projectId?: string) {
  const frontend = useFrontend(space, projectId)
  const storage = 'relay:interface:v1' + (space === undefined ? '' : ':' + space)
  const local = useLocalText(storage)
  const saved = useMemo(() => read(local.text, space), [local.text, space])
  const scope = frontend.draftScope
  const book = useDesignerBook(scope)
  const slot = useDesignerSlot(scope, 'layout')
  const draft = useMemo(() => readLayoutDraft(slot.text, space), [slot.text, space])
  // Component values can change without a new installed definition.
  const base = useMemo(() => JSON.stringify([saved.savedAt, saved.current]), [saved])
  const definition = useMemo(() => draft?.design && JSON.stringify(draft.design), [draft?.design])
  const [proposal, stage] = useState<Preview>()
  const activeScope = useRef<string | undefined>(scope)
  useLayoutEffect(() => {
    activeScope.current = scope
    return () => {
      activeScope.current = undefined
    }
  }, [scope])
  if (proposal && proposal.scope !== scope) stage(undefined)
  const preview =
    proposal?.scope === scope && !slot.paused && proposal.definition === definition ? proposal : undefined
  const recovery = !!slot.text && (slot.paused || !draft || (!!draft.design && !preview))
  const code = recovery ? undefined : draft?.code
  const [error, warn] = useState('')
  const design = preview?.design ?? saved.current
  const data = preview?.data ?? saved.data ?? {}
  const stale = !!preview && preview.original !== local.text
  const [statuses, setStatuses] = useState(() => new Map<symbol, Status>())
  const report = useCallback((instance: symbol, status?: Status) => {
    setStatuses((old) => {
      if (old.get(instance) === status) return old
      const copy = new Map(old)
      if (status) copy.set(instance, status)
      else copy.delete(instance)
      return copy
    })
  }, [])
  function write(next: Stored) {
    if (activeScope.current !== scope || readLocalText(storage) !== local.text || stale) {
      warn('The saved design changed in another tab. Discard this preview and try again.')
      return false
    }
    try {
      local.updateDurably((raw) => {
        if (raw !== local.text) throw Error('The saved design changed in another tab.')
        return JSON.stringify(next)
      })
      stage(undefined)
      warn('')
      return true
    } catch (error) {
      warn(error instanceof Error ? error.message : 'Could not save this design.')
      return false
    }
  }

  function replace(next: Revision) {
    const { history, ...current } = saved
    return write({ ...next, savedAt: Date.now(), history: [current, ...history].slice(0, historyLimit) })
  }

  // Apply the result to the same version the worker read. Distinct
  // components can finish concurrently. Always merge into the latest data.
  function commit(key: string, expected: string, next: string) {
    if (expected === next) return
    if (preview) {
      stage((current) =>
        current?.design === preview.design && (current.data[key] ?? '{}') === expected
          ? { ...current, data: { ...current.data, [key]: next } }
          : current,
      )
      return
    }
    local.updateText((raw) => {
      const current = read(raw, space)
      if (
        JSON.stringify(current.current) !== JSON.stringify(design) ||
        (current.data?.[key] ?? '{}') !== expected
      )
        throw new Error('This component changed in another window. Retry with its latest state.')
      return JSON.stringify({ ...current, data: { ...current.data, [key]: next } })
    })
  }
  function saveLayout(next?: LayoutDraft, paused = false) {
    return book.write('layout', next ? JSON.stringify(next) : '', paused)
  }

  async function propose(
    next: Design,
    project: Project | undefined,
    signal: AbortSignal,
    review: () => Promise<void>,
    intent?: 'code' | 'resume',
  ) {
    if (recovery && intent !== 'resume')
      throw Error('Resume or discard the unfinished layout before starting a new preview.')
    if (code && intent !== 'code') throw Error('Preview or revert the unfinished component edits first.')
    const started = slot.version
    if (!validDesign(next, space)) throw new Error('Invalid interface design.')
    const retained = retainValues(data, design?.components, next.components)
    if (next.components?.length) {
      const { checkComponents } = await import('./evaluate')
      signal.throwIfAborted()
      const views = await checkComponents(next.components, project, retained, signal, space)
      const [{ checkScenarios }, { checkVisual }] = await Promise.all([
        import('./scenarios'),
        import('./visual'),
      ])
      await checkScenarios(next.components, signal, space)
      for (const { component, view } of views)
        await checkVisual(view, component.location, signal, component.source, space)
      signal.throwIfAborted()
      await review()
    }
    signal.throwIfAborted()
    if (
      activeScope.current !== scope ||
      started !== slot.version ||
      stale ||
      readLocalText(storage) !== local.text
    )
      throw new Error('The saved design changed. Generate again.')
    const rebased = draft?.rebased || (draft && draft.base !== base) ? true : undefined
    const saving = saveLayout({
      base,
      design: next,
      code: intent === 'resume' ? draft?.code : undefined,
      rebased,
    })
    const written = slot.version
    await saving
    signal.throwIfAborted()
    if (activeScope.current !== scope || written !== slot.version || readLocalText(storage) !== local.text)
      throw Error('The saved design changed. Open the saved layout to review it.')
    if (scope !== 'coding' && (slot.failed || slot.saved?.text !== slot.text))
      throw Error('Could not save the layout preview. Your request has been kept.')
    stage({
      scope,
      design: next,
      definition: JSON.stringify(next),
      original: local.text,
      data: retained,
      rebased,
      resetsData: !!preview?.resetsData || Object.keys(data).some((key) => !Object.hasOwn(retained, key)),
    })
    warn('')
  }

  return {
    frontend,
    design,
    preview,
    stale,
    error,
    data,
    commit,
    report,
    pending: statuses.size > 0,
    failed: [...statuses.values()].includes('error'),
    temporary: local.temporary,
    propose,
    layoutDraft: {
      recovery,
      invalid: !!slot.text && !draft,
      stale: !!draft && draft.base !== base,
      saving: !!slot.saving,
      failed: !!slot.failed,
      code,
      edit(design: Design, edits: Record<string, string>) {
        if (activeScope.current !== scope || recovery || stale) return
        if (Object.keys(edits).length)
          void saveLayout({ ...draft, base: draft?.base ?? base, code: { design, edits } })
        else if (draft?.design) void saveLayout({ ...draft, code: undefined })
        else void saveLayout()
      },
      async resume(project: Project | undefined, signal: AbortSignal) {
        if (activeScope.current !== scope || !recovery || !draft || slot.saving) return
        if (draft.design) await propose(draft.design, project, signal, async () => {}, 'resume')
        else await book.write('layout', slot.text)
      },
      discard() {
        if (activeScope.current === scope && recovery && !slot.saving) void saveLayout()
      },
    },
    discard() {
      if (activeScope.current !== scope || !preview || slot.saving) return
      warn('')
      stage(undefined)
      if (code) void saveLayout({ base: draft?.base ?? base, code }, true)
      else void saveLayout()
    },
    keep() {
      if (
        preview &&
        !code &&
        !slot.failed &&
        !slot.saving &&
        !statuses.size &&
        replace({ current: preview.design, data: preview.data })
      )
        void saveLayout()
    },
    reset() {
      replace({ current: null })
    },
    history: saved.history,
    restore(index: number) {
      if (!preview && saved.history[index]) replace(saved.history[index])
    },
    undo:
      saved.history.length === 0
        ? undefined
        : () => write({ ...saved.history[0], history: saved.history.slice(1) }),
  }
}
type State = ReturnType<typeof useWorkspaceDesign>
type DesignHost =
  | { project: Project; run: (c: Command) => void; space?: never; spaceName?: never }
  | { space: string; spaceName?: string; project?: never; run?: never }
export const DesignContext = createContext<
  | (State &
      DesignHost & {
        accounts?: Account[]
        refreshSnapshot: () => Promise<boolean>
      })
  | null
>(null)
export const useDesign = () => useContext(DesignContext)

function style(css: string) {
  return Object.fromEntries(
    declarations(css, true).map(([key, value]) => [
      key.replace(/-([a-z])/g, (_, c) => c.toUpperCase()),
      value,
    ]),
  )
}

function styles(design: Design, space?: string) {
  const targets: Record<string, string> = space === undefined ? surfaces : deskSurfaces
  const root = space === undefined ? '.app' : '.desk-home[data-design-space="' + CSS.escape(space) + '"]'
  return design.rules
    .map(({ target, css }) => {
      if (!Object.hasOwn(targets, target)) return ''
      const selector = root + ' ' + targets[target]
      const lines = declarations(css)
      const replaceArt = target === 'office' && lines.some(([key]) => key.startsWith('background'))
      return (
        selector +
        '{' +
        lines.map(([k, v]) => k + ':' + v + '!important;').join('') +
        '}' +
        (replaceArt ? selector + '>canvas:first-child{display:none!important}' : '')
      )
    })
    .join('\n')
}

export function DesignStyle() {
  const { design, space } = useDesign() ?? {}
  const rules = useMemo(() => design && styles(design, space), [design, space])
  return rules ? <style>{rules}</style> : null
}

function Clock() {
  const [time, change] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => change(new Date()), 15000)
    return () => clearInterval(id)
  }, [])
  return <time>{time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
}
function panelData(p?: Project) {
  if (!p) return { data: { clock: <Clock /> } as Record<string, ReactNode>, completed: 0, total: 0 }
  const completed = p.tasks.filter((t) => t.status === 'completed').length
  const total = p.tasks.filter((t) => t.status !== 'cancelled').length
  const data: Record<string, React.ReactNode> = {
    project: p.name,
    branch: p.branch || '—',
    clock: <Clock />,
    agents: p.workers.filter((w) => !w.archived).length,
    running: p.activityStale ? '—' : p.workers.filter((w) => !w.archived && w.run).length,
    openIssues: p.issues.filter((i) => !i.closed).length,
    queued: p.tasks.filter((t) => t.status === 'queued').length,
    completed,
    progress: total ? Math.round((completed / total) * 100) + '%' : '—',
  }
  return { data, completed, total }
}
function component(
  item: Item,
  { data, completed, total }: ReturnType<typeof panelData>,
  run: ((c: Command) => void) | undefined,
  index: number,
) {
  const { kind, label, css } = item
  const props = { style: style(css), 'data-component': kind }
  if (kind === 'heading')
    return (
      <strong key={index} {...props}>
        {label}
      </strong>
    )
  if (kind === 'text')
    return (
      <span key={index} {...props}>
        {label}
      </span>
    )
  const name = kind.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())
  if (run && shortcuts.includes(kind))
    return (
      <button key={index} type="button" title={name} {...props} onClick={() => run(kind as Command)}>
        {label || name}
      </button>
    )
  return (
    <span key={index} {...props}>
      <span>{label || name}</span> <b>{data[kind]}</b>
      {kind === 'progress' && total > 0 && (
        <progress aria-label={label || name} value={completed} max={total} />
      )}
    </span>
  )
}

const LiveComponent = lazy(() => import('./LiveComponent'))

// Keep the settings and undo controls reachable even if a view fails to render.
class ComponentBoundary extends Component<
  { children: ReactNode; report: State['report'] },
  { failed: boolean }
> {
  state = { failed: false }
  private token = Symbol()
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.report(this.token, 'error')
  }
  componentWillUnmount() {
    this.props.report(this.token)
  }
  render() {
    if (this.state.failed)
      return (
        <div role="alert" className="extension-error">
          Could not render this component. Open Workspace settings to change the design.
        </div>
      )
    return this.props.children
  }
}

export function DesignSlot({ location, project }: { location: Location; project?: Project }) {
  const context = useDesign()
  if (!context?.design) return null
  const panels = context.design.panels.filter((panel) => panel.location === location)
  const components = context.design.components?.filter((item) => item.location === location) ?? []
  if (!panels.length && !components.length) return null
  const activeProject = context.space === undefined ? (project ?? context.project) : undefined
  const data = panelData(activeProject)
  return (
    <div className="design-slot" data-location={location}>
      {panels.map((panel, i) => (
        <div key={i} className="design-panel" style={style(panel.css)}>
          {panel.items.map((item, index) => component(item, data, context.run, index))}
        </div>
      ))}
      {components.map((item) => (
        <ComponentBoundary
          key={JSON.stringify([
            activeProject?.id ?? context.space,
            item.id,
            item.source,
            item.permissions,
            item.apis,
            !!context.preview,
          ])}
          report={context.report}
        >
          <Suspense fallback={<div role="status">Loading {item.name}…</div>}>
            <LiveComponent component={item} project={activeProject} context={context} />
          </Suspense>
        </ComponentBoundary>
      ))}
    </div>
  )
}

export function DesignReview({ banner = false, busy = false }: { banner?: boolean; busy?: boolean }) {
  const ctx = useDesign()
  if (!ctx?.preview) return null
  return (
    <div className={'design-review' + (banner ? ' banner' : '')} role="group" aria-label="Design preview">
      <strong>{ctx.preview.design.name}</strong>
      {!banner && <p>{ctx.preview.design.summary}</p>}
      {!banner && ctx.preview.resetsData && (
        <p>
          Changed components start with fresh data. Undo design restores the prior version and local component
          state. API writes are separate.
        </p>
      )}
      {ctx.preview.rebased && (
        <p>
          The installed design changed since this draft was saved. Keeping this preview replaces that design.
        </p>
      )}
      {(ctx.stale || ctx.error) && (
        <span role="alert">{ctx.error || 'Saved design changed in another tab.'}</span>
      )}
      {ctx.failed && <span role="alert">Fix the failed component before keeping this design.</span>}
      <div>
        {banner && ctx.run && (
          <button type="button" onClick={() => ctx.run?.('workspace')}>
            Refine
          </button>
        )}
        <button type="button" disabled={busy || ctx.layoutDraft.saving} onClick={ctx.discard}>
          Discard
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={ctx.keep}
          disabled={
            busy ||
            ctx.stale ||
            ctx.pending ||
            ctx.layoutDraft.saving ||
            ctx.layoutDraft.failed ||
            !!ctx.layoutDraft.code
          }
        >
          Keep design
        </button>
      </div>
    </div>
  )
}

export function DesignHistory({ busy = false }: { busy?: boolean }) {
  const ctx = useDesign()
  if (!ctx || ctx.preview || !ctx.history.length) return null
  return (
    <details className="design-history">
      <summary>Version history ({ctx.history.length})</summary>
      <p>Restore a design and its local component state. Saved API data stays unchanged.</p>
      <ol>
        {ctx.history.map(({ current, savedAt }, index) => (
          <li key={index}>
            <div>
              <strong>{current?.name ?? 'Default design'}</strong>
              {savedAt && (
                <time dateTime={new Date(savedAt).toISOString()}>{new Date(savedAt).toLocaleString()}</time>
              )}
              {current && <span>{current.summary}</span>}
            </div>
            <button className="btn" type="button" disabled={busy} onClick={() => ctx.restore(index)}>
              Restore version
            </button>
          </li>
        ))}
      </ol>
    </details>
  )
}
