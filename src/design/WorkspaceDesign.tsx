import {
  createContext,
  useContext,
  useMemo,
  useState,
  useEffect,
  useCallback,
  Suspense,
  lazy,
  Component,
  type ReactNode,
} from 'react'
import { readValues, retainValues, type ComponentSource, type Values } from './componentData'
import { declarations, validDesign, surfaces, shortcuts } from '../../server/design-spec.mjs'
import { useLocalText, readLocalText } from '../localDrafts'
import type { Command } from '../preferences'
import type { Account, Project } from '../types'
import './design.css'

type Item = { kind: string; label: string; css: string }
type Location = 'workspace' | 'sidebar' | 'chat' | 'abovePrompt'
export type Design = {
  components?: ComponentSource[]
  name: string
  summary: string
  rules: { target: keyof typeof surfaces; css: string }[]
  panels: { location: Location; css: string; items: Item[] }[]
}
const storage = 'relay:interface:v1'
type Stored = { current: Design | null; previous?: Design | null; data?: Values; previousData?: Values }
type Preview = { design: Design; original: string; data: Values; resetsData: boolean }
function read(raw: string): Stored {
  try {
    const saved = JSON.parse(raw)
    if (saved.current === null || validDesign(saved.current)) {
      return {
        current: saved.current,
        previous: saved.previous === null || validDesign(saved.previous) ? saved.previous : undefined,
        data: readValues(saved.data),
        previousData: readValues(saved.previousData),
      }
    }
  } catch {}
  return { current: null }
}

type Status = 'pending' | 'error'
export function useWorkspaceDesign() {
  const local = useLocalText(storage)
  const saved = useMemo(() => read(local.text), [local.text])
  const [preview, stage] = useState<Preview>()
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
    if (readLocalText(storage) !== local.text || stale) {
      warn('The saved design changed in another tab. Discard this preview and try again.')
      return
    }
    local.setText(JSON.stringify(next))
    stage(undefined)
    warn('')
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
      const current = read(raw)
      if (
        JSON.stringify(current.current) !== JSON.stringify(design) ||
        (current.data?.[key] ?? '{}') !== expected
      )
        throw new Error('This component changed in another window. Retry with its latest state.')
      return JSON.stringify({ ...current, data: { ...current.data, [key]: next } })
    })
  }
  return {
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
    async propose(next: Design, project: Project, signal: AbortSignal, review: () => Promise<void>) {
      if (!validDesign(next)) throw new Error('Invalid interface design.')
      const retained = retainValues(data, design?.components, next.components)
      if (next.components?.length) {
        const { checkComponents } = await import('./evaluate')
        signal.throwIfAborted()
        const views = await checkComponents(next.components, project, retained, signal)
        const [{ checkScenarios }, { checkVisual }] = await Promise.all([
          import('./scenarios'),
          import('./visual'),
        ])
        await checkScenarios(next.components, signal)
        for (const { component, view } of views)
          await checkVisual(view, component.location, signal, component.source)
        signal.throwIfAborted()
        await review()
      }
      signal.throwIfAborted()
      if (stale || readLocalText(storage) !== local.text)
        throw new Error('The saved design changed. Generate again.')
      warn('')
      stage({
        design: next,
        original: local.text,
        data: retained,
        resetsData: !!preview?.resetsData || Object.keys(data).some((key) => !Object.hasOwn(retained, key)),
      })
    },
    discard() {
      warn('')
      stage(undefined)
    },
    keep() {
      if (preview && !statuses.size)
        write({
          current: preview.design,
          previous: saved.current,
          data: preview.data,
          previousData: saved.data,
        })
    },
    reset() {
      write({ current: null, previous: saved.current, previousData: saved.data })
    },
    undo:
      saved.previous === undefined
        ? undefined
        : () => write({ current: saved.previous ?? null, data: saved.previousData }),
  }
}
type State = ReturnType<typeof useWorkspaceDesign>
export const DesignContext = createContext<
  | (State & {
      project: Project
      accounts?: Account[]
      refreshSnapshot: () => Promise<boolean>
      run: (c: Command) => void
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

function styles(design: Design) {
  return design.rules
    .map(({ target, css }) => {
      const selector = '.app ' + surfaces[target]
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
  const design = useDesign()?.design
  const rules = useMemo(() => design && styles(design), [design])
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
function panelData(p: Project) {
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
  run: (c: Command) => void,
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
  if (shortcuts.includes(kind))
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
  const activeProject = project ?? context.project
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
            activeProject.id,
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
        <p>Changed components start with fresh data. Undo design restores the prior version and its data.</p>
      )}
      {(ctx.stale || ctx.error) && (
        <span role="alert">{ctx.error || 'Saved design changed in another tab.'}</span>
      )}
      {ctx.failed && <span role="alert">Fix the failed component before keeping this design.</span>}
      <div>
        {banner && (
          <button type="button" onClick={() => ctx.run('workspace')}>
            Refine
          </button>
        )}
        <button type="button" disabled={busy} onClick={ctx.discard}>
          Discard
        </button>
        <button
          type="button"
          className="btn primary"
          onClick={ctx.keep}
          disabled={busy || ctx.stale || ctx.pending}
        >
          Keep design
        </button>
      </div>
    </div>
  )
}
