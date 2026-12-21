import {
  Activity,
  ChevronDown,
  Ellipsis,
  Inbox,
  LayoutGrid,
  ListChecks,
  MessagesSquare,
  PanelRight,
} from 'lucide-react'
import { useLocalText } from './localDrafts'
import { ReviewCount } from './missions/ScheduledInbox'
import { MissionsShortcut } from './ProjectTree'
import { titles, type Go, type Nav, type Page } from './Work'
import type { Project } from './types'

type Props = {
  page: Page
  project: Project
  nav: Nav
  go: Go
  hidden: string[]
  inboxScope: string
  repositoryInbox: boolean
  decisions: number
  reviews: number
  activityPanel?(): void
}
const primary = [
  ['overview', LayoutGrid],
  ['inbox', Inbox],
  ['tasks', ListChecks],
] as const
const secondary = ['messages', 'activity', 'missions'] as const

export function WorkspaceNav({
  page,
  project,
  nav,
  go,
  hidden,
  inboxScope,
  repositoryInbox,
  decisions,
  reviews,
  activityPanel,
}: Props) {
  const preference = useLocalText('relay:nav-expanded')
  const expanded = preference.text === 'yes'
  const main = primary.filter(([id]) => !hidden.includes(id))
  const other = secondary.filter((id) => !hidden.includes(id))
  // A shortcut or deep link can land on a secondary page with More closed.
  // Leave that page visible and selected. Never conceal a customized last link.
  const fold = main.length > 0 && other.length > 1
  const extras = other.filter((id) => !fold || expanded || page === id)
  if (!main.length && !other.length) return null
  return (
    <nav aria-label="Workspace">
      {main.map(([id, Icon]) => (
        <button
          key={id}
          className={page === id ? 'selected' : ''}
          aria-current={page === id ? 'page' : undefined}
          aria-description={id === 'inbox' ? inboxScope : undefined}
          onClick={() => nav(id)}
        >
          <Icon size={17} />
          {id === 'inbox' && repositoryInbox ? 'Repository inbox' : titles[id]}
          {id === 'inbox' && decisions > 0 && <em>{decisions}</em>}
          {id === 'inbox' && <ReviewCount count={reviews} />}
        </button>
      ))}
      {fold && (
        <button
          className="nav-more"
          aria-expanded={expanded}
          title={other.map((id) => (id === 'missions' ? 'Missions' : titles[id])).join(', ')}
          onClick={() => preference.setText(expanded ? '' : 'yes')}
        >
          <Ellipsis size={17} />
          {expanded ? 'Less' : 'More'}
          <ChevronDown size={14} aria-hidden />
        </button>
      )}
      {extras.map((id) => {
        if (id === 'missions') return <MissionsShortcut p={project} go={go} key={id} />
        const Icon = id === 'messages' ? MessagesSquare : Activity
        const link = (
          <button
            key={id}
            className={page === id ? 'selected' : ''}
            aria-current={page === id ? 'page' : undefined}
            onClick={() => nav(id)}
          >
            <Icon size={17} />
            {titles[id]}
          </button>
        )
        return id === 'activity' && activityPanel ? (
          <div className="inline mobile-activity" key={id}>
            {link}
            <button aria-label="Activity sidebar" onClick={activityPanel}>
              <PanelRight size={15} /> Sidebar
            </button>
          </div>
        ) : (
          link
        )
      })}
    </nav>
  )
}
