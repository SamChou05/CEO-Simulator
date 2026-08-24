import { useId } from 'react'
import { uniqueById } from '../missions/missionChoices'
import type { Project } from '../types'
import { projectLevel, setProjectLevel } from './settings'
import './project-alerts.css'

function distinguish(project: Project, projects: Project[]) {
  const others = projects.filter((p) => p !== project && p.name === project.name)
  if (!others.length) return ''
  if (!project.cwd || others.some((p) => p.cwd === project.cwd)) return project.id
  return project.cwd
}

export function ProjectAlerts({
  projects,
  enabled,
  important,
}: {
  projects: Project[]
  enabled: boolean
  important: boolean
}) {
  const help = useId()
  const live = uniqueById(projects).filter((p) => !p.demo)
  if (!live.length) return null
  const rows = live.map((project) => ({ project, level: projectLevel(project.id) }))
  const custom = rows.filter(({ level }) => level !== 'default').length
  const unavailable = rows.some(({ level }) => level === 'unavailable')
  return (
    <details className="project-alerts">
      <summary>
        Project alerts{' '}
        <small>{unavailable ? 'Check settings' : custom ? custom + ' customized' : 'Using defaults'}</small>
      </summary>
      <p id={help}>
        {!enabled
          ? 'Desktop alerts are off. Project choices apply once enabled.'
          : important
            ? 'The default allows only blockers and decisions.'
            : 'The default allows all new issues.'}{' '}
        Choose “Use default” to reset a project.
      </p>
      {rows.map(({ project, level }) => {
        const detail = distinguish(project, live)
        return (
          <label className="pref-row" key={project.id}>
            <span>
              {project.name}
              {detail && <small>{detail}</small>}
              {level === 'unavailable' && (
                <small role="alert">
                  Couldn’t save or read this choice. This project is muted in this tab. Other tabs may still
                  notify. Choose again to retry.
                </small>
              )}
            </span>
            <select
              aria-label={'Desktop alerts for ' + project.name + (detail ? ' · ' + detail : '')}
              aria-describedby={help}
              value={level}
              onChange={(event) => setProjectLevel(project.id, event.target.value)}
            >
              <option value="default">Use default</option>
              <option value="important">Blockers &amp; decisions</option>
              <option value="off">Off</option>
              {level === 'unavailable' && (
                <option value="unavailable" disabled>
                  Off in this tab
                </option>
              )}
            </select>
          </label>
        )
      })}
    </details>
  )
}
