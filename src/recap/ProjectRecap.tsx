import { useState } from 'react'
import {
  CheckCheck,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Files,
  MessageSquareText,
  TriangleAlert,
} from 'lucide-react'
import type { Go } from '../Work'
import { attentionState, readQuiet } from '../attention/signals.mjs'
import { useLocalText } from '../localDrafts'
import { by, elapsed } from '../model'
import type { Project } from '../types'
import { recap, type RecapRow } from './summary.mjs'
import { nextReview, readReview } from './review.mjs'
import './recap.css'

const groups = {
  risks: ['Still needs attention', TriangleAlert],
  decisions: ['Decisions', MessageSquareText],
  finished: ['Finished work', CircleCheck],
  evidence: ['Evidence', Files],
} as const
type Group = keyof typeof groups
type Props = { p: Project; go: Go }

function GroupRows({ group, rows, p, go }: Props & { group: Group; rows: RecapRow[] }) {
  const [expanded, setExpanded] = useState(false)
  if (!rows.length) return null
  const [heading, Icon] = groups[group]
  const toggle = expanded ? 'Show less' : 'Show ' + (rows.length - 2) + ' more'
  return (
    <div className="recap-group" data-group={group}>
      <h3>
        <Icon size={15} /> {heading} <span>{rows.length}</span>
      </h3>
      {rows.slice(0, expanded ? undefined : 2).map(({ key, panel, title, worker, at, label, detail }) => (
        <button key={key} className="recap-row" onClick={() => go(panel, p)}>
          <span>
            <strong className="ov-clamp" title={title}>
              {title}
            </strong>
            <span className="recap-meta">
              {[label, by(p, worker)?.name, detail].filter(Boolean).join(' · ')}
              {at && <time title={new Date(at).toLocaleString()}> · {elapsed(at)}</time>}
            </span>
          </span>
          <ChevronRight size={14} />
        </button>
      ))}
      {rows.length > 2 && (
        <button
          className="ov-more"
          aria-label={toggle + ' in ' + heading}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={14} /> {toggle}
        </button>
      )}
    </div>
  )
}

function stamp(at: number) {
  return new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
}

function reviewStatus(updates: number, risks: number, since: number) {
  if (updates) return updates + (updates === 1 ? ' update' : ' updates') + ' · This browser only'
  if (risks) return 'Open items stay visible until resolved.'
  return since ? 'No later changes in the available history.' : 'No updates in the available history.'
}

export function ProjectRecap({ p, go, id }: Props & { id: string }) {
  const scope = JSON.stringify([!!p.demo, p.id])
  const review = useLocalText('relay:recap:review:v1:' + scope)
  const mute = useLocalText('relay:recap:mute:v1:' + scope)
  const [includeHidden, setIncludeHidden] = useState(false)
  const now = Date.now()
  const marker = readReview(review.text, now)
  const { at: since, seen } = marker
  const muted = mute.text === 'on'
  // Read the shared thread preferences without pruning records for other projects.
  const threads = useLocalText('relay:attention:threads:v1')
  const quiet = threads.text ? attentionState([p], readQuiet(threads.text), now).quiet : undefined
  const filtered = recap(p, since, { muted, quiet, seen })
  const all = muted || quiet?.size ? recap(p, since, { seen }) : filtered
  const hidden =
    all.finished.length + all.evidence.length - filtered.finished.length - filtered.evidence.length
  const summary = includeHidden ? all : filtered
  const changes = [...summary.finished, ...summary.decisions, ...summary.evidence]
  // A newer snapshot may still be in flight. Do not mark up to the wall clock
  // or let the date on a persistent open request advance the review marker.
  const next = hidden && !includeHidden ? undefined : nextReview(marker, changes, now)
  const markHint = next
    ? `Mark updates through ${stamp(next.at)} reviewed for ${p.name}. Open requests stay visible.`
    : hidden && !includeHidden
      ? 'Include hidden updates to review this project'
      : 'No dated changes to mark'

  function mark() {
    if (!next) return
    review.setText(JSON.stringify(next))
    setIncludeHidden(false)
  }

  return (
    <section className="recap" id={id} aria-label={'Review summary for ' + p.name}>
      <div className="recap-bar">
        <span role="status">
          {since ? 'Reviewed through ' + stamp(since) : 'First review · Available history'}
        </span>
        <label title="Hide finished work and evidence in this summary. Decisions and open requests stay visible.">
          <input
            type="checkbox"
            checked={muted}
            onChange={(e) => {
              mute.setText(e.target.checked ? 'on' : '')
              setIncludeHidden(false)
            }}
          />
          Mute routine updates
        </label>
      </div>
      {summary.limited && (
        <p className="recap-warning">
          The activity log here covers 200 events. Older changes may be missing.
        </p>
      )}
      {(review.temporary || mute.temporary) && (
        <p role="status">Browser storage is unavailable. Changes here last only until you reload.</p>
      )}
      <div className="recap-groups">
        {(Object.keys(groups) as Group[]).map((group) => (
          <GroupRows key={group} group={group} rows={summary[group]} go={go} p={p} />
        ))}
      </div>
      <div className="recap-bar">
        {hidden ? (
          <button
            className="recap-filter"
            aria-expanded={includeHidden}
            onClick={() => setIncludeHidden(!includeHidden)}
          >
            {includeHidden
              ? 'Hide routine updates again'
              : 'Include ' + hidden + ' hidden ' + (hidden === 1 ? 'update' : 'updates') + ' to review'}
          </button>
        ) : (
          <span>{reviewStatus(changes.length, summary.risks.length, since)}</span>
        )}
        <button className="link" disabled={!next} onClick={mark} title={markHint}>
          <CheckCheck size={15} /> Mark project reviewed
        </button>
      </div>
    </section>
  )
}
