import { useLayoutEffect, useRef } from 'react'
import { FolderGit2, GitFork, UsersRound } from 'lucide-react'
import type { MissionScope } from '../missions/scope'
import type { Panel, Project, Worker } from '../types'
import { checkoutGroup, MapCard } from './MapCard'
import './map-files.css'

type Props = {
  p: Project
  workers: Worker[]
  focus: (id: string) => void
  selected?: string
  open: (panel: Panel) => void
  scope?: MissionScope
}

export function MapFiles({ p, workers, focus, selected, open, scope }: Props) {
  const current = useRef<HTMLDivElement>(null)
  const selectedPath = workers.find((w) => w.id === selected)?.cwd || p.cwd
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [selected, selectedPath])

  // Only visible agents get cards. Sharing follows the checkout across the
  // entire project, even when a mission hides everyone else in that folder.
  const visible = new Set(workers.map((w) => w.id))
  const groups = new Map<string | undefined, Worker[]>()
  for (const w of workers) {
    const cwd = w.cwd || p.cwd
    const group = groups.get(cwd)
    if (group) group.push(w)
    else groups.set(cwd, [w])
  }

  return (
    <div className="map-files" role="region" aria-label="Agents by checkout">
      <p className="map-files-hint">
        {p.demo
          ? 'These agents share an example checkout. No local files are used.'
          : 'Agents in the same checkout see each other’s edits. Separate worktrees keep their own files.'}
      </p>
      <div className="map-files-groups">
        {Array.from(groups, ([cwd, members]) => {
          const all = checkoutGroup(p, members[0])
          const hidden = all.filter((w) => !visible.has(w.id))
          const outside = scope && hidden.every((w) => !scope.participants.has(w.id))
          const worktree = cwd !== p.cwd
          const Icon = worktree ? GitFork : FolderGit2
          const title = p.demo ? 'Example checkout' : worktree ? 'Worktree' : 'Project checkout'
          // Prefer a row of 192–226px cards. Leave room for the heading on small groups.
          const frame = 26 + (members.length - 1) * 12
          return (
            <section
              className="map-files-group"
              key={cwd || ''}
              aria-label={p.demo || !cwd ? title : title + ' · ' + cwd}
              style={{
                flexBasis: members.length * 192 + frame,
                flexGrow: members.length,
                maxWidth: members.length * 226 + frame + 92,
              }}
            >
              <div className="map-files-heading">
                <h3>
                  <Icon size={16} aria-hidden />
                  {title}
                </h3>
                {all.length > 1 ? (
                  <span>
                    <UsersRound size={13} aria-hidden />
                    Shared by {all.length}
                  </span>
                ) : (
                  <span>1 agent</span>
                )}
              </div>
              {!p.demo && <code dir="ltr">{cwd || 'Path unavailable'}</code>}
              {hidden.length > 0 && (
                <p className="map-files-peers">
                  <strong>{outside ? 'Outside this mission' : 'Also sharing'} · </strong>
                  {hidden.map((w) => w.name).join(', ')}
                </p>
              )}
              <div className="map-files-cards">
                {members.map((w) => (
                  <div key={w.id} ref={selected === w.id ? current : null}>
                    <MapCard
                      p={p}
                      w={w}
                      scope={scope}
                      selected={selected === w.id}
                      onSelect={() => focus(w.id)}
                      open={open}
                    />
                  </div>
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
