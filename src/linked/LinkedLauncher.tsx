import { useEffect, useMemo, useState } from 'react'
import { FileUp } from 'lucide-react'
import { onDemand } from '../onDemand'
import type { Account } from '../types'
import type { Project } from './model'
import { planLabels } from './planLabels'
import { createProject, listProjects, projectOrder } from './store'
import './workspace.css'

const ImportPlan = onDemand(() => import('./ImportPlan'), 'Opening import…')
const Workspace = onDemand(() => import('./Workspace'), 'Opening workspace…')

export default function LinkedLauncher({ accounts }: { accounts?: Account[] }) {
  const [projects, setProjects] = useState<Project[]>([])
  const [importing, show] = useState(false)
  const [active, open] = useState<Project>()
  const [error, fail] = useState(false)
  const labels = useMemo(() => planLabels(projects), [projects])
  useEffect(() => {
    let ticket = 0
    function refresh() {
      const current = ++ticket
      void listProjects().then(
        (items) => {
          if (current !== ticket) return
          setProjects(items)
          fail(false)
        },
        () => {
          if (current === ticket) fail(true)
        },
      )
    }
    refresh()
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('relay:linked') : null
    channel?.addEventListener('message', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      ticket++
      window.removeEventListener('focus', refresh)
      channel?.close()
    }
  }, [active])
  return (
    <>
      {!!projects.length && (
        <select
          className="linked-picker"
          aria-label="Open linked workspace"
          value=""
          onChange={(e) => open(projects.find((p) => p.id === e.target.value))}
        >
          <option disabled value="">
            Linked workspaces
          </option>
          {projects.map((p) => (
            <option value={p.id} key={p.id}>
              {labels.get(p.id) ?? p.name}
            </option>
          ))}
        </select>
      )}
      <button type="button" className="btn" onClick={() => show(true)}>
        <FileUp size={15} aria-hidden="true" />
        Import a plan
      </button>
      {error && (
        <span className="routine-message" role="status">
          Local plans unavailable
        </span>
      )}
      {importing && (
        <ImportPlan
          close={() => show(false)}
          create={async (name, items) => {
            const project = await createProject(name, items)
            setProjects((list) => [...list.filter((p) => p.id !== project.id), project].sort(projectOrder))
            show(false)
            open(project)
          }}
        />
      )}
      {active && (
        <Workspace
          key={active.id}
          initial={active}
          label={labels.get(active.id) ?? active.name}
          accounts={accounts}
          close={() => open(undefined)}
        />
      )}
    </>
  )
}
