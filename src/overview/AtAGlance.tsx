import { useId, useState } from 'react'
import { ChevronDown, ChevronRight, CircleCheck, Gauge, Users, Waypoints } from 'lucide-react'
import { finalCheck } from '../checks/attemptCheck'
import { unique, uniqueById } from '../records'
import type { Project, Panel } from '../types'
import type { Go } from '../Work'
import type { UsageSnapshot } from '../usage/Usage'
import type { Row } from './summary.mjs'
import './at-a-glance.css'

type Entry = { project: Project; label: string; info: string; panel: Panel }
type Props = {
  projects: (Project & { usage?: UsageSnapshot })[]
  tags: Map<string, string>
  priority: Row[]
  go: Go
}

export function AtAGlance({ projects, tags, priority, go }: Props) {
  const [tab, setTab] = useState<string>()
  const id = useId()
  const active: Entry[] = [],
    usage: Entry[] = []
  const tested: (Entry & { at: number })[] = []
  let total = 0,
    partial = false,
    any = false,
    overflow = false
  for (const project of uniqueById(projects)) {
    const working = new Set(project.tasks.filter((t) => t.status === 'working').map((t) => t.worker))
    for (const worker of uniqueById(project.workers)) {
      if (!worker.archived && (worker.run || working.has(worker.id))) {
        active.push({
          project,
          label: worker.name,
          info: unique(project.tasks, worker.run?.task)?.title || worker.role,
          panel: { kind: 'thread', id: worker.id },
        })
      }
    }
    for (const issue of uniqueById(project.issues)) {
      if (!issue.acceptance?.finalCheck) continue
      const task = unique(project.tasks, issue.task)
      const check = finalCheck(project, issue, unique(task?.attempts ?? [], issue.acceptance.attempt))
      if (!check || task?.status !== 'completed') continue
      const delivery = issue.delivery?.revision === check.revision ? issue.delivery : undefined
      const state = delivery
        ? (delivery.state === 'merged' ? 'Merged' : 'Published') + ' #' + delivery.number
        : 'Tested'
      tested.push({
        project,
        label: task.title,
        info: [state, check.branch, check.revision.slice(0, 8)].join(' · '),
        panel: { kind: 'issue', id: issue.id },
        at: issue.acceptance.at,
      })
    }
    // Use the same worker ledger as Usage. History reads belong to the
    // explicit rolling-window comparison, never a streamed Overview update.
    const ledger = project.usage?.workers
    const meters = Array.isArray(ledger) ? ledger : []
    const incomplete = !ledger || meters.some((w) => w.partial || (w.turns > 0 && w.tokens == null))
    const tokens = meters.some((w) => w.tokens != null)
      ? meters.reduce((sum, w) => sum + (w.tokens ?? 0), 0)
      : undefined
    const turns = meters.reduce((sum, w) => sum + w.turns, 0)
    partial ||= incomplete
    if (tokens != null) {
      total += tokens
      any = true
    }
    overflow ||= !Number.isSafeInteger(total)
    usage.push({
      project,
      label:
        tokens == null || !Number.isSafeInteger(tokens)
          ? 'Unknown'
          : tokens.toLocaleString() + ' tokens' + (incomplete ? ' · Partial' : ''),
      info: turns + (turns === 1 ? ' turn' : ' turns'),
      panel: { kind: 'usage' },
    })
  }
  tested.sort((a, b) => b.at - a.at)
  const bottleneck = priority
    .filter((row) => !!row.impact?.length && !row.peerIssue)
    .sort((a, b) => b.impact!.length - a.impact!.length)[0]
  const waiting = bottleneck?.impact?.length ?? 0
  const group = (name: string, rows: Entry[], count: string, icon: React.ReactNode) => ({
    name,
    rows,
    count,
    icon,
  })
  const groups = [
    group('Active agents', active, String(active.length), <Users size={15} />),
    group('Tested results', tested, String(tested.length), <CircleCheck size={15} />),
    group(
      'Reported tokens',
      usage,
      !any || overflow ? 'Unknown' : total.toLocaleString() + (partial ? ' · Partial' : ''),
      <Gauge size={15} />,
    ),
  ]
  const current = groups.find((g) => g.name === tab)
  const title = (p: Project) => [p.name, tags.get(p.id)].filter(Boolean).join(' · ')
  return (
    <section className="ov-skim" aria-label="Workspace at a glance">
      <div className="ov-skim-strip">
        <button
          type="button"
          disabled={!bottleneck}
          className="ov-skim-priority"
          onClick={() => bottleneck && go(bottleneck.panel, bottleneck.project)}
        >
          <span>
            <Waypoints size={15} />
            {bottleneck ? 'Largest blocker' : 'Needs attention'}
          </span>
          <strong className="ov-truncate">
            {bottleneck
              ? title(bottleneck.project) + ' · ' + waiting + ' downstream'
              : priority.length + ' items'}
          </strong>
        </button>
        {groups.map((g) => (
          <button
            key={g.name}
            type="button"
            aria-expanded={tab === g.name}
            aria-controls={tab === g.name ? id : undefined}
            onClick={() => setTab(tab === g.name ? undefined : g.name)}
          >
            <span>
              {g.icon}
              {g.name}
              <ChevronDown size={12} />
            </span>
            <strong>{g.count}</strong>
          </button>
        ))}
      </div>
      {current && (
        <div id={id} className="ov-skim-detail">
          {tab === 'Tested results' && (
            <p>
              Accepted results with a passing final check. Open a receipt to verify the current branches and
              inspect delivery.
            </p>
          )}
          {tab === 'Reported tokens' && (
            <p>Current project usage. Partial totals may be low when a provider omits readings.</p>
          )}
          {!current.rows.length && <p>No {current.name.toLowerCase()}.</p>}
          {current.rows.map((row, index) => (
            <button
              type="button"
              key={JSON.stringify([row.project.id, row.panel.kind, row.panel.id, index])}
              onClick={() => go(row.panel, row.project)}
            >
              <span>{title(row.project)}</span>
              <strong>{row.label}</strong>
              <span>{row.info}</span>
              <ChevronRight size={15} />
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
