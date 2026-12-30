import { ArrowUpRight, FileUp, RefreshCw } from 'lucide-react'
import { useEffect, useState } from 'react'
import { deskNames, type Destination } from '../desks/types'
import { kinds, type Project, type View } from '../linked/model'
import { planLabels } from '../linked/planLabels'
import { drafts } from '../linked/recordDraft'
import Records from '../linked/Records'
import { createProject, listProjects } from '../linked/store'
import { onDemand } from '../onDemand'
import type { Account } from '../types'
import '../linked/workspace.css'
import './app-pane.css'

const ImportPlan = onDemand(() => import('../linked/ImportPlan'), 'Opening import…')
const Workspace = onDemand(() => import('../linked/Workspace'), 'Opening workspace…')
const AppSessions = onDemand(() => import('../frontends/AppSessions'))
const FieldDrafts = onDemand(() => import('../frontends/FieldDrafts'))
type Props = {
  space: string
  tabId: string
  accounts?: Account[]
  navigate: (space: Destination) => void
}
type Selection = { plan: string; view: string }
const all: View = { name: 'All records', layout: 'list', kinds: [...kinds] }
const custom = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function planViews(project: Project) {
  if (project.views.some((view) => view.kinds.length === kinds.length)) return project.views
  const names = new Set(project.views.map((view) => view.name.trim().toLowerCase()))
  let name = all.name
  for (let i = 2; names.has(name.toLowerCase()); i++) name = all.name + ' ' + i
  return [{ ...all, name }, ...project.views]
}

function restore(key: string): Selection {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value?.plan === 'string' && typeof value.view === 'string') return value
  } catch {}
  return { plan: '', view: '' }
}

// Linked plans currently belong to Today. No plan is implicitly selected and
// another tab's choice never replaces a live editor or changes this tab's scope.
function Plans({ storage, accounts }: { storage: string; accounts?: Account[] }) {
  const [selection, setSelection] = useState(() => restore(storage))
  const [catalog, setCatalog] = useState<Map<string, string>>()
  const [project, setProject] = useState<Project>()
  const [dirty, setDirty] = useState<string[]>([])
  const [draftError, warn] = useState(false)
  const [error, fail] = useState(false)
  const [temporary, setTemporary] = useState(false)
  const [attempt, refresh] = useState(0)
  const [importing, setImporting] = useState(false)
  const [editor, open] = useState<{ initial: Project; record?: string; label: string }>()
  const { plan, view } = selection
  const active = project?.id === plan ? project : undefined
  const views = active ? planViews(active) : []
  const chosen = views.find((v) => v.name === view)
  const current = chosen ?? views.find((v) => v.kinds.length === kinds.length) ?? all
  const retry = () => refresh((n) => n + 1)

  function select(next: Selection) {
    if (next.plan !== plan) {
      setDirty([])
      warn(false)
    }
    setSelection(next)
    try {
      if (next.plan) localStorage.setItem(storage, JSON.stringify(next))
      else localStorage.removeItem(storage)
      setTemporary(false)
    } catch {
      setTemporary(true)
    }
  }

  useEffect(() => {
    let ticket = 0
    let draftTicket = 0
    let known = new Set<string>()
    async function readDrafts() {
      const request = ++draftTicket
      try {
        const result = await drafts(plan)
        if (request !== draftTicket) return
        setDirty(result.dirty)
        warn(false)
      } catch {
        if (request === draftTicket) warn(true)
      }
    }
    async function read() {
      const request = ++ticket
      try {
        const plans = await listProjects()
        if (request !== ticket) return
        const labels = planLabels(plans)
        known = new Set(plans.map(({ id }) => id))
        setCatalog(new Map(plans.map((item) => [item.id, labels.get(item.id) ?? item.name])))
        const selected = plans.find((item) => item.id === plan)
        setProject(selected)
        fail(false)
        if (selected) void readDrafts()
      } catch {
        if (request === ticket) fail(true)
      }
    }
    void read()
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('relay:linked') : null
    channel?.addEventListener('message', ({ data }) => {
      if (typeof data !== 'string') return
      if (data === 'drafts:' + plan && known.has(plan)) void readDrafts()
      else if (!data.startsWith('drafts:') && (data === plan || !known.has(data))) void read()
    })
    window.addEventListener('focus', read)
    return () => {
      ticket++
      draftTicket++
      channel?.close()
      window.removeEventListener('focus', read)
    }
  }, [plan, attempt])

  function show(record?: string) {
    if (active && !error) open({ initial: active, label: catalog?.get(plan) ?? active.name, record })
  }

  return (
    <>
      <div className="pane-tool-heading">
        <h2>Linked plans</h2>
        <div className="pane-tool-actions">
          <button className="btn" type="button" onClick={() => setImporting(true)}>
            <FileUp size={15} aria-hidden="true" /> Import plan here
          </button>
          <button
            className="icon-btn"
            type="button"
            aria-label="Refresh plans"
            title="Refresh plans"
            onClick={retry}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </div>
      {temporary && (
        <p role="alert">Couldn’t save this choice. Reopening the tab may show the previous plan.</p>
      )}
      {error && <p role="alert">Couldn’t read saved plans. Try Refresh plans.</p>}
      {!catalog && !error && <p role="status">Reading plans…</p>}
      {catalog && (
        <div className="app-pane-picker">
          <label>
            Today plan
            <select
              aria-label="Today plan"
              value={catalog.has(plan) ? plan : ''}
              onChange={(event) => select({ plan: event.target.value, view: '' })}
            >
              <option value="">Choose a plan</option>
              {Array.from(catalog, ([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {active && views.length > 1 && (
            <label>
              View
              <select
                aria-label="Plan view"
                value={current.name}
                onChange={(event) => select({ plan, view: event.target.value })}
              >
                {views.map((option) => (
                  <option key={option.name} value={option.name}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {catalog && !error && !active && (
        <p className="pane-tool-note" role="status">
          {plan && !catalog.has(plan)
            ? 'The saved plan is unavailable. Choose another plan or refresh.'
            : catalog.size
              ? 'Choose a plan to see its saved records in this tab.'
              : 'Import a CSV, Markdown or text file to start a plan in Today.'}
        </p>
      )}
      {active && !error && (
        <>
          <div className="pane-tool-heading">
            <h3>{catalog?.get(plan) ?? active.name}</h3>
            <button className="btn" type="button" onClick={() => show()}>
              Open workspace
            </button>
          </div>
          {draftError && <p role="alert">Couldn’t check for unfinished drafts. Showing saved records.</p>}
          {view && !chosen && <p role="status">This view is unavailable. Showing all records.</p>}
          <section
            className="app-pane-records"
            data-pane-owner={JSON.stringify([active.id, active.revision, current.name])}
            aria-label="Saved plan records"
          >
            <Records items={active.items} view={current} open={show} dirtyIds={dirty} />
          </section>
        </>
      )}
      {importing && (
        <ImportPlan
          close={() => setImporting(false)}
          create={async (name, items) => {
            const next = await createProject(name, items)
            select({ plan: next.id, view: '' })
            setImporting(false)
            const channel =
              typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('relay:linked') : null
            channel?.postMessage(next.id)
            channel?.close()
          }}
        />
      )}
      {editor && (
        <Workspace
          backLabel="Back to pane"
          initial={editor.initial}
          initialRecordId={editor.record}
          label={editor.label}
          accounts={accounts}
          close={() => {
            open(undefined)
            retry()
          }}
        />
      )}
    </>
  )
}

export default function AppPane({ space, tabId, accounts, navigate }: Props) {
  const [history, show] = useState(false)
  const storage = 'relay:app-pane:v1:' + space + ':' + tabId
  const destinations: Destination[] = ['today', 'content', 'operations']
  if (custom.test(space)) destinations.push(space as Destination)
  return (
    <section className="pane-tool app-pane" aria-label="Relay app launcher">
      {space === 'today' ? (
        <Plans key={storage} storage={storage} accounts={accounts} />
      ) : (
        <>
          <h2>Relay apps</h2>
          <p className="pane-tool-note">
            Open Today to browse linked plans. Your local app work stays in its workspace.
          </p>
        </>
      )}
      {space !== 'coding' && (
        <details
          className="app-pane-history"
          key={storage}
          onToggle={(event) => show(event.currentTarget.open)}
        >
          <summary>Saved app work in this workspace</summary>
          {history && (
            <>
              <AppSessions space={space} />
              <FieldDrafts space={space} />
              <p className="pane-tool-note">No saved app sessions or field drafts here.</p>
            </>
          )}
        </details>
      )}
      <div className="pane-tool-actions">
        {destinations.map((to) => (
          <button className="btn" key={to} type="button" onClick={() => navigate(to)}>
            {to.startsWith('custom-')
              ? 'Open this workspace'
              : 'Open ' + deskNames[to as keyof typeof deskNames]}
            <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  )
}
