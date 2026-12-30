import { useContext, useState } from 'react'
import { ArrowUpRight, ChevronRight, GitBranch } from 'lucide-react'
import { agentLabels } from '../agentLabel'
import type { Destination } from '../desks/types'
import { live, status, statuses } from '../model'
import { projectTags } from '../projectLabels'
import { uniqueById } from '../records'
import type { Project, Task } from '../types'
import { CodingPaneContext } from './codingContext'
import './coding-pane.css'

type Props = { navigate: (space: Destination) => void; tabId?: string }

function initialProject(key: string | undefined, current?: string) {
  try {
    return (key && localStorage.getItem(key)) || current || ''
  } catch {
    return current || ''
  }
}

export default function CodingPane({ navigate, tabId }: Props) {
  const desktop = useContext(CodingPaneContext)
  const projects = uniqueById(desktop?.projects ?? []).filter((project) => !project.demo)
  const tags = projectTags(projects)
  const key = tabId && 'relay:pane-coding:' + tabId
  const [selected, select] = useState(() => initialProject(key, desktop?.current))
  const [temporary, warn] = useState(false)
  const project = projects.find((item) => item.id === selected)
  function choose(id: string) {
    select(id)
    if (!key) return
    try {
      localStorage.setItem(key, id)
      warn(false)
    } catch {
      warn(true)
    }
  }

  return (
    <section className="pane-tool pane-coding" aria-label="Coding">
      <header className="pane-tool-heading">
        <h2>Coding</h2>
        <button
          type="button"
          className="btn"
          disabled={desktop?.disconnected}
          onClick={() => (project && desktop ? desktop.open(project.id) : navigate('coding'))}
        >
          Open Coding <ArrowUpRight size={14} aria-hidden="true" />
        </button>
      </header>
      {!!projects.length && (
        <select
          aria-label="Coding project"
          value={project?.id ?? ''}
          onChange={(event) => choose(event.target.value)}
        >
          {!project && (
            <option value="" disabled>
              Choose a project
            </option>
          )}
          {projects.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
              {tags.has(id) && ' · ' + tags.get(id)}
            </option>
          ))}
        </select>
      )}
      {temporary && <p role="alert">This project selection couldn’t be saved. It may change on reload.</p>}
      {desktop?.disconnected && (
        <p role="status" data-pane-offline="" className="pane-tool-note">
          Reconnecting to Relay. Showing the last received activity.
        </p>
      )}
      {project ? (
        <Activity key={project.id} project={project} />
      ) : (
        <p role="status" className="pane-tool-note">
          {!desktop
            ? 'Open Coding to view your projects and agents.'
            : !projects.length
              ? 'Open a repository or create a project in Coding to see its tasks and agents here.'
              : 'Choose a project above to see its tasks and agents.'}
        </p>
      )}
    </section>
  )
}

const pageSize = 15

function Activity({ project }: { project: Project }) {
  const [query, search] = useState('')
  const [limit, show] = useState(pageSize)
  const roster = uniqueById(project.workers)
  const agents = roster.filter((worker) => !worker.archived)
  const names = agentLabels(roster)
  for (const worker of roster) if (!names.has(worker.id)) names.set(worker.id, worker.name)
  const issues = uniqueById(project.issues).filter((issue) => !issue.closed)
  const tasks = uniqueById(project.tasks)
  const needle = query.trim().toLowerCase()
  const results = tasks
    .filter(
      (task) =>
        !needle ||
        [task.title, names.get(task.worker), statuses[task.status]].some((field) =>
          field?.toLowerCase().includes(needle),
        ),
    )
    .sort((a, b) => Number(live(b)) - Number(live(a)) || b.at - a.at)

  return (
    <>
      {((project.branch && !project.noRepository) || project.paused || project.storageHold) && (
        <div className="coding-meta">
          {project.branch && !project.noRepository && (
            <span>
              <GitBranch size={14} aria-hidden="true" />
              {project.branch}
            </span>
          )}
          {project.paused && <strong>Queue paused</strong>}
          {project.storageHold && <strong>Saving interrupted</strong>}
        </div>
      )}
      {!!issues.length && (
        <details className="coding-decisions">
          <summary>Needs review · {issues.length}</summary>
          <ul>
            {issues.map((issue) => (
              <li key={issue.id}>{issue.title}</li>
            ))}
          </ul>
          <p className="pane-tool-note">Open Coding to respond.</p>
        </details>
      )}
      {!!agents.length && (
        <details className="coding-agents">
          <summary>Agents · {agents.length}</summary>
          <ul>
            {agents.map((agent) => {
              const state = status(project, agent)
              return (
                <li key={agent.id}>
                  <span>
                    {names.get(agent.id)}
                    {agent.role && <small>{agent.role}</small>}
                  </span>
                  <span className="coding-status" data-state={state}>
                    {statuses[state]}
                    {agent.queuePaused && ' · Queue paused'}
                  </span>
                </li>
              )
            })}
          </ul>
        </details>
      )}
      <h3>Tasks · {tasks.length}</h3>
      {!tasks.length ? (
        <p className="pane-tool-note">No tasks yet. Open Coding to assign work.</p>
      ) : (
        <>
          <input
            type="search"
            aria-label="Find tasks"
            placeholder="Find a task, agent or status"
            value={query}
            onChange={(event) => {
              search(event.target.value)
              show(pageSize)
            }}
          />
          {!results.length && (
            <p role="status" className="pane-tool-note">
              No matching tasks.
            </p>
          )}
          <div className="coding-tasks" data-pane-owner={project.id}>
            {results.slice(0, limit).map((task) => (
              <TaskRow key={task.id} task={task} agent={names.get(task.worker)} />
            ))}
          </div>
          {results.length > limit && (
            <button type="button" className="btn" onClick={() => show(limit + pageSize)}>
              Show more tasks ({results.length - limit} remaining)
            </button>
          )}
        </>
      )}
    </>
  )
}

function TaskRow({ task, agent }: { task: Task; agent?: string }) {
  const [expanded, expand] = useState(false)
  const fields = [
    ['Waiting on', task.waitReason],
    ['Result', task.result],
    ['Request', task.context],
    ['Expected outcome', task.expected],
    ['Files', task.files],
  ].filter(([, value]) => !!value)
  return (
    <article>
      <button
        data-record-id={task.id}
        data-pane-source={task.title + ' · ' + statuses[task.status]}
        type="button"
        aria-expanded={expanded}
        onClick={() => expand(!expanded)}
      >
        <ChevronRight size={15} aria-hidden="true" />
        <span>
          <strong>{task.title}</strong>
          <span className="coding-meta">
            <span className="coding-status" data-state={task.status}>
              {statuses[task.status]}
            </span>
            <span>{agent || 'Agent unavailable'}</span>
          </span>
        </span>
      </button>
      {expanded && (
        <dl>
          {fields.map(([name, value]) => (
            <div key={name}>
              <dt>{name}</dt>
              <dd dir="auto">{value}</dd>
            </div>
          ))}
          <div>
            <dt>Created</dt>
            <dd>{new Date(task.at).toLocaleString()}</dd>
          </div>
        </dl>
      )}
    </article>
  )
}
