import { onDemand } from './onDemand'
import { useState } from 'react'
import { Blocks, Pin, SquareTerminal, X } from 'lucide-react'
import { catalog } from './projectToolCatalog'
import { WorkspaceShortcuts, type LaunchShortcut } from './WorkspaceShortcuts'
import { unique } from './records'
import { projectTags } from './projectLabels'
import type { Action, DetailProps, Panel, Project } from './types'
import { displayKey, shortcut, type Prefs, type WorkspacePrefs } from './preferences'
import './project-tools.css'

const panels = {
  missions: onDemand(() => import('./missions/Missions')),
  teams: onDemand(() => import('./teams/Teams')),
  usage: onDemand(() => import('./usage/Usage')),
  files: onDemand(() => import('./files/Files')),
  attention: onDemand(() => import('./attention/Attention')),
  preview: onDemand(() => import('./preview/Preview')),
  github: onDemand(() => import('./github/GitHub')),
  terminal: onDemand(() => import('./terminal/TerminalPanel'), 'Opening terminal…'),
}
export const TerminalPanel = panels.terminal
export function isProjectTool(kind: string): kind is keyof typeof panels {
  return Object.hasOwn(panels, kind)
}
type Jump = (p: Project, panel?: Panel) => void
export function ToolPanel(props: DetailProps & { jump: Jump; actFor: (project: string) => Action }) {
  const { panel, p, close, open } = props
  if (!isProjectTool(panel.kind)) return null
  if (panel.kind === 'terminal' && p.demo)
    return (
      <div className="utility">
        <h2>
          <SquareTerminal size={18} />
          Terminal
          <button className="icon-btn" aria-label="Close terminal" onClick={close}>
            <X size={17} />
          </button>
        </h2>
        <p>
          Open a local repository to start a shell or review a project script. Demo agents have no local
          checkout.
        </p>
        <button className="btn primary" onClick={() => open({ kind: 'repo' })}>
          Open repository
        </button>
      </div>
    )
  if (panel.kind === 'github')
    return <panels.github {...props} onOpenTask={(id) => open({ kind: 'task', id })} />
  const Component = panels[panel.kind]
  return <Component {...props} />
}

export { toolIcons } from './projectToolCatalog'

const repoTools = new Set(['discover', 'files', 'terminal', 'git', 'github'])
function pinned(p: Project, prefs: Prefs) {
  const tool = prefs.projectViews[p.id]?.tool || 'git'
  return p.noRepository && repoTools.has(tool) ? 'teams' : tool
}
export function PinnedTool({ p, prefs, open }: { p: Project; prefs: Prefs; open: (panel: Panel) => void }) {
  const tool = catalog.find((t) => t.id === pinned(p, prefs)) || catalog.find((t) => t.id === 'git')!
  const title = tool.id === 'git' ? 'Review Git changes' : tool.name
  return (
    <button className="brief-btn git-entry" title={title} onClick={() => open({ kind: tool.id })}>
      <tool.icon size={16} />
      <span>{tool.name}</span>
    </button>
  )
}

export function ProjectTools({
  p,
  projects,
  ui,
  jump,
  launch,
  close,
  worker,
}: {
  p: Project
  projects: Project[]
  ui: WorkspacePrefs
  jump: Jump
  launch: LaunchShortcut
  close: () => void
  worker?: string
}) {
  const [selected, setSelected] = useState(p.id)
  const [editing, setEditing] = useState(false)
  const project = projects.find((t) => t.id === selected) || p
  const active = pinned(project, ui.prefs)
  const available = unique(projects, selected) === project
  const tags = projectTags(projects)
  return (
    <section className="tool-launcher">
      <div className="tl-heading">
        <Blocks size={19} />
        <h2>Project tools</h2>
        <select
          aria-label="Tools for project"
          value={project.id}
          onChange={(e) => {
            setEditing(false)
            setSelected(e.target.value)
          }}
        >
          {projects.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
              {tags.has(x.id) && ' · ' + tags.get(x.id)}
              {x.demo && ' · Demo'}
            </option>
          ))}
        </select>
        <button className="icon-btn" aria-label="Close project tools" onClick={close}>
          <X size={17} />
        </button>
      </div>
      {available && (
        <WorkspaceShortcuts
          key={project.id}
          project={project}
          ui={ui}
          launch={launch}
          edit={setEditing}
          editing={editing}
        />
      )}
      <div className="tl-items" hidden={available && editing}>
        {catalog
          .filter((t) => !project.noRepository || !repoTools.has(t.id))
          .map(({ id, name, description, icon: Icon }) => {
            const binding = shortcut(ui.prefs, id)
            const title = active === id ? name + ' pinned to toolbar' : 'Pin ' + name + ' to toolbar'
            return (
              <div className="tl-item" key={id}>
                <button
                  className="tl-launch"
                  aria-label={name}
                  onClick={() =>
                    jump(project, { kind: id, worker: project.id === p.id ? worker : undefined })
                  }
                >
                  <Icon size={19} />
                  <span>
                    <strong>
                      {name}
                      {binding && <kbd>{displayKey(binding)}</kbd>}
                    </strong>
                    <small>{description}</small>
                  </span>
                </button>
                {id !== 'brief' && (
                  <button
                    className="icon-btn tl-pin"
                    aria-label={title}
                    title={title}
                    aria-pressed={active === id}
                    onClick={() => ui.view(project.id, { tool: id })}
                  >
                    <Pin size={14} />
                  </button>
                )}
              </div>
            )
          })}
      </div>
      <p hidden={available && editing}>Pin a tool to keep it on this project’s toolbar.</p>
    </section>
  )
}
