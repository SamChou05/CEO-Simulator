import { lazy, useState } from 'react'
import {
  BellRing,
  Blocks,
  BookOpenText,
  ChartNoAxesCombined,
  Files,
  GitCompare,
  GitPullRequest,
  Monitor,
  MessagesSquare,
  Pin,
  SquareTerminal,
  Users,
  Workflow,
  X,
} from 'lucide-react'
import type { Action, DetailProps, Panel, Project } from './types'
import { displayKey, shortcut, type Prefs, type WorkspacePrefs } from './preferences'
import './project-tools.css'

const panels = {
  missions: lazy(() => import('./missions/Missions')),
  teams: lazy(() => import('./teams/Teams')),
  usage: lazy(() => import('./usage/Usage')),
  files: lazy(() => import('./files/Files')),
  attention: lazy(() => import('./attention/Attention')),
  preview: lazy(() => import('./preview/Preview')),
  github: lazy(() => import('./github/GitHub')),
  terminal: lazy(() => import('./terminal/TerminalPanel')),
}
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

const catalog = [
  {
    id: 'discover',
    name: 'Find Codex threads',
    icon: MessagesSquare,
    description: 'Preview history before importing',
  },
  { id: 'missions', name: 'Missions', icon: Workflow, description: 'Plan work and follow dependencies' },
  { id: 'teams', name: 'Team templates', icon: Users, description: 'Save roles and assemble a team' },
  {
    id: 'attention',
    name: 'Attention center',
    icon: BellRing,
    description: 'Review blockers across projects',
  },
  { id: 'usage', name: 'Usage', icon: ChartNoAxesCombined, description: 'Inspect runs and set turn limits' },
  { id: 'files', name: 'Files', icon: Files, description: 'Explore a checkout and cite lines' },
  { id: 'terminal', name: 'Terminal', icon: SquareTerminal, description: 'Run shells and project scripts' },
  { id: 'git', name: 'Changes', icon: GitCompare, description: 'Compare code and request fixes' },
  { id: 'github', name: 'GitHub', icon: GitPullRequest, description: 'Inspect issues and pull requests' },
  { id: 'preview', name: 'Preview', icon: Monitor, description: 'Open local apps and assign feedback' },
  {
    id: 'brief',
    name: 'Project brief',
    icon: BookOpenText,
    description: 'Edit shared context and decisions',
  },
] as const
export const toolIcons = new Map<string, typeof Blocks>(catalog.map(({ id, icon }) => [id, icon]))

function pinned(p: Project, prefs: Prefs) {
  return prefs.projectViews[p.id]?.tool || 'git'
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
  close,
  worker,
}: {
  p: Project
  projects: Project[]
  ui: WorkspacePrefs
  jump: Jump
  close: () => void
  worker?: string
}) {
  const [selected, setSelected] = useState(p.id)
  const project = projects.find((t) => t.id === selected) || p
  const active = pinned(project, ui.prefs)
  return (
    <section className="tool-launcher">
      <div className="tl-heading">
        <Blocks size={19} />
        <h2>Project tools</h2>
        <select
          aria-label="Tools for project"
          value={project.id}
          onChange={(e) => setSelected(e.target.value)}
        >
          {projects.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
              {x.demo && ' · Demo'}
            </option>
          ))}
        </select>
        <button className="icon-btn" aria-label="Close project tools" onClick={close}>
          <X size={17} />
        </button>
      </div>
      <div className="tl-items">
        {catalog.map(({ id, name, description, icon: Icon }) => {
          const binding = shortcut(ui.prefs, id)
          const title = active === id ? name + ' pinned to toolbar' : 'Pin ' + name + ' to toolbar'
          return (
            <div className="tl-item" key={id}>
              <button
                className="tl-launch"
                aria-label={name}
                onClick={() => jump(project, { kind: id, worker: project.id === p.id ? worker : undefined })}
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
      <p>Pin a tool to keep it on this project’s toolbar.</p>
    </section>
  )
}
