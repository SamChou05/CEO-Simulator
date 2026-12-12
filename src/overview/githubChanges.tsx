import { useState } from 'react'
import { ChevronDown, ChevronRight, GitPullRequest } from 'lucide-react'
import type { Go } from '../Work'
import { label } from '../github/model'
import { changes } from '../github/watch'
import { useWatchChanges } from '../github/watchStore'
import { uniqueById } from '../missions/missionChoices'
import { elapsed } from '../model'
import type { Project } from '../types'
import './githubChanges.css'

function observation(at?: number) {
  if (!at || at > Date.now()) return <span className="ov-gh-age">Age unknown</span>
  const when = new Date(at)
  const age = elapsed(at)
  return (
    <time dateTime={when.toISOString()} title={when.toLocaleString()}>
      Seen {age === 'now' ? 'just now' : age + ' ago'}
    </time>
  )
}

function identity(p: Project, projects: Project[]) {
  const same = projects.filter((other) => other !== p && p.name === other.name)
  return [p.name, same.length > 0 && p.cwd, same.some((other) => other.cwd === p.cwd) && p.id]
    .filter(Boolean)
    .join(' · ')
}

export function GitHubChanges({ projects, go }: { projects: Project[]; go: Go }) {
  const [open, setOpen] = useState(false)
  const [more, setMore] = useState(false)
  const real = uniqueById(projects)
  const snapshot = useWatchChanges(real.map((p) => p.id))
  if (!snapshot) return null
  const { groups, unavailable, conflicts } = snapshot
  const rows = real.flatMap((project) => (groups.get(project.id) ?? []).map((row) => ({ ...row, project })))
  if (!rows.length && !unavailable && !conflicts.length) return null
  return (
    <section className="ov-card ov-github" aria-label="Tracked GitHub changes">
      <h2>
        <button type="button" className="ov-gh-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <GitPullRequest size={16} aria-hidden />
          <span>GitHub changes</span>
          <small>{rows.length ? rows.length + ' pending' : 'Tracking unavailable'}</small>
          <ChevronDown size={15} aria-hidden />
        </button>
      </h2>
      {open && (
        <>
          {unavailable && <p role="status">Saved tracking is unavailable. Some changes may be missing.</p>}
          {conflicts.map(({ project, repo }) => {
            const p = real.find((row) => row.id === project)
            return (
              p && (
                <p key={JSON.stringify([project, repo])} role="status">
                  Tracking differs between tabs for {identity(p, real)} · {repo}. Open GitHub → Tracked to
                  resolve it.
                </p>
              )
            )
          })}
          {rows.length > 0 && (
            <p>
              Last seen in this browser. Open to check the origin and refresh from GitHub. Choose Acknowledge
              to clear a change.
            </p>
          )}
          {rows
            .slice(0, more ? undefined : 3)
            .map(({ project, repo, watch, temporary, originFailed, current }, index) => {
              const { kind, number, observedAt } = watch
              const who = project.workers.find((w) => w.id === watch.worker && !w.archived)
              const source = identity(project, real)
              const item = repo + ' · ' + (kind === 'pr' ? 'PR' : 'Issue') + ' #' + number
              return (
                <div key={JSON.stringify([project.id, repo, kind, number])}>
                  {rows[index - 1]?.project !== project && <h3>{source}</h3>}
                  <button
                    type="button"
                    className="ov-gh-item"
                    disabled={!project.cwd}
                    onClick={() => {
                      if (current())
                        go({ kind: 'github', tab: 'overview', github: { repo, kind, number } }, project)
                    }}
                  >
                    <span className="ov-gh-sr">{source} · </span>
                    <span className="ov-meta">
                      <b>{label(watch.current!.state)}</b>
                      <span>{who?.name || 'Owner unavailable'}</span>
                      {temporary && <span>This tab only</span>}
                      {observation(observedAt)}
                    </span>
                    <strong>{item}</strong>
                    <span className="ov-gh-delta">{changes(watch).join(' · ')}</span>
                    {!project.cwd ? (
                      <span className="ov-gh-warning">Checkout unavailable</span>
                    ) : (
                      originFailed && <span className="ov-gh-warning">Origin unverified · Open to retry</span>
                    )}
                    {project.cwd && <ChevronRight size={15} aria-hidden />}
                  </button>
                </div>
              )
            })}
          {rows.length > 3 && (
            <button type="button" className="ov-more" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Show fewer' : 'Show all ' + rows.length + ' changes'}
              <ChevronDown size={14} aria-hidden />
            </button>
          )}
        </>
      )}
    </section>
  )
}
