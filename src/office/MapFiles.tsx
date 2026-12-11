import { useLayoutEffect, useRef } from 'react'
import { FolderGit2, GitFork, MessageSquareText, UsersRound } from 'lucide-react'
import type { MissionScope } from '../missions/scope'
import type { Panel, Project, Worker } from '../types'
import { checkoutGroup, checkoutPath, MapCard } from './MapCard'
import type { ActivityViewer } from './MapCardLive'
import type { CardSettings } from './mapCardSettings'
import './map-files.css'

type Props = {
  p: Project
  workers: Worker[]
  activity?: ActivityViewer
  settings?: (id: string) => CardSettings | undefined
  focus: (id: string, origin?: HTMLButtonElement) => void
  inspectorId?: string
  selected?: string
  open: (panel: Panel) => void
  scope?: MissionScope
}

export function MapFiles({
  p,
  workers,
  focus,
  selected,
  open,
  scope,
  inspectorId,
  settings,
  activity,
}: Props) {
  const current = useRef<HTMLDivElement>(null)
  const active = workers.find((w) => w.id === selected)
  const selectedPath = active && checkoutPath(p, active)
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [selected, selectedPath])

  // Only visible agents get cards. Sharing follows the checkout across the
  // entire project, even when a mission hides everyone else in that folder.
  const visible = new Set(workers.map((w) => w.id))
  const groups = new Map<string | null | undefined, Worker[]>()
  for (const w of workers) {
    const cwd = checkoutPath(p, w)
    const group = groups.get(cwd)
    if (group) group.push(w)
    else groups.set(cwd, [w])
  }

  return (
    <div className="map-files" role="region" aria-label="Agents by checkout">
      {!(groups.size === 1 && groups.has(null)) && (
        <p className="map-files-hint">
          {p.demo
            ? 'These agents share an example checkout. No local files are used.'
            : 'Agents in the same checkout see each other’s edits. Separate worktrees keep their own files.'}
        </p>
      )}
      <div className="map-files-groups">
        {Array.from(groups, ([cwd, members]) => {
          const textOnly = cwd === null
          const all = checkoutGroup(p, members[0])
          const hidden = all.filter((w) => !visible.has(w.id))
          const outside = scope && hidden.every((w) => !scope.participants.has(w.id))
          const worktree = !!cwd && cwd !== p.cwd
          const Icon = textOnly ? MessageSquareText : worktree ? GitFork : FolderGit2
          const checkout = p.demo ? 'Example checkout' : worktree ? 'Worktree' : 'Project checkout'
          const title = textOnly ? 'Text only · No checkout' : checkout
          // Prefer a row of 192–226px cards. Leave room for the heading on small groups.
          const frame = 26 + (members.length - 1) * 12
          return (
            <section
              className="map-files-group"
              key={textOnly ? 'text' : 'files:' + (cwd || '')}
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
                  <span>
                    {members.length} {members.length === 1 ? 'agent' : 'agents'}
                  </span>
                )}
              </div>
              {textOnly ? (
                <p className="map-files-peers">Text responses only. No access to files or tools.</p>
              ) : (
                !p.demo && <code dir="ltr">{cwd || 'Path unavailable'}</code>
              )}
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
                      activity={activity}
                      scope={scope}
                      settings={settings?.(w.id)}
                      selected={selected === w.id}
                      inspectorId={inspectorId}
                      onSelect={(worker, origin) => focus(worker.id, origin)}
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
