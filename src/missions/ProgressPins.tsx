import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpenCheck, ChevronDown } from 'lucide-react'
import type { DetailProps } from '../types'
import type { MissionProject } from './plan'
import { missionPinStatus, type PinGroup, type PinRow } from './missionPinStatus'
import './ProgressPins.css'

type Props = Pick<DetailProps, 'open'> & { p: MissionProject; run: string }
type Summary = NonNullable<ReturnType<typeof missionPinStatus>>

function summaryLabel({ affected, open, unavailable, groups, validLaunch }: Summary) {
  if (affected)
    return (
      affected +
      (affected === 1 ? ' open stage affected' : ' open stages affected') +
      (unavailable.length
        ? ' · ' + unavailable.length + ' unknown'
        : !validLaunch
          ? ' · Launch pins unknown'
          : '')
    )
  if (unavailable.length || !validLaunch) return 'Incomplete stage data'
  if (open) return 'Current on ' + open + (open === 1 ? ' open stage' : ' open stages')
  return groups.some((g) => g.rows.some((r) => r.revision)) ? 'History only' : 'No active pins'
}

function caption(row: PinRow, latest?: number) {
  const version = 'v' + row.revision
  if (row.category === 'historical') {
    const label = row.status === 'completed' ? 'Completed' : 'Cancelled'
    return label + (row.revision ? ' · Historical ' + version : ' · Pin removed')
  }
  if (row.state === 'removed') return 'No longer required'
  if (row.state === 'current') return 'Current ' + version
  const change =
    row.state === 'changed'
      ? 'Changed · ' + version + ' → v' + latest
      : row.state === 'withdrawn'
        ? 'Withdrawn · Pinned ' + version
        : 'Missing · Pinned ' + version
  return change + ' · ' + row.action
}

// Keep one line per version and action, with actionable changes first.
// Stage numbers always refer to launch order, even when task titles repeat.
function byVersion(group: PinGroup) {
  const counts = { affected: 0, current: 0, removed: 0, historical: 0 }
  const rows = new Map<string, PinRow[]>()
  for (const row of group.rows) {
    counts[row.category]++
    const label = caption(row, group.revision)
    if (!rows.has(label)) rows.set(label, [])
    rows.get(label)!.push(row)
  }
  const order = Object.keys(counts)
  const rank = (items: PinRow[]) => order.indexOf(items[0].category)
  const bands = [...rows].sort(([, a], [, b]) => rank(a) - rank(b))
  const fold = group.rows.length - counts.affected > 3
  const split = fold ? bands.findIndex(([, items]) => items[0].category !== 'affected') : bands.length
  const more = Object.entries(counts)
    .filter(([key, count]) => key !== 'affected' && count)
    .map(([key, count]) => count + ' ' + key)
    .join(' · ')
  return { bands, split, more }
}

function excerpt(group: PinGroup) {
  if (!group.text) return 'Missing decision'
  const text = group.text
    .slice(0, 100)
    .replace(/[\ud800-\udbff]$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return group.text.length <= 100 ? text : text + '…'
}

function Decision({
  group,
  stages,
  unknown,
  showId,
  open,
}: {
  group: PinGroup
  stages: number
  unknown: number
  showId: boolean
  open: Props['open']
}) {
  const id = useId()
  const pinned = group.rows.filter((r) => r.revision)
  const count = pinned.length
  const mixed = new Set(pinned.map((r) => r.revision)).size > 1
  const { bands, split, more } = byVersion(group)
  const lines = bands.map(([label, rows], i) => (
    <div className="mp-row" key={label}>
      <span id={id + '-' + i} className={rows[0].category === 'affected' ? 'ms-warning' : 'ms-muted'}>
        {label}
      </span>
      <div className="mp-stages">
        {rows.map((row) => (
          <button
            type="button"
            key={row.targetKey + '-' + row.stage + '-' + group.revision}
            data-stage={row.stage}
            title={row.title}
            aria-label={'Stage ' + row.stage + ' · ' + row.action + ' · ' + row.title}
            aria-describedby={id + ' ' + id + '-' + i}
            onClick={() => open(row.panel)}
          >
            Stage {row.stage}
            {rows.length === 1 && <span className="mp-name"> · {row.title}</span>}
          </button>
        ))}
      </div>
    </div>
  ))
  return (
    <article data-decision-id={group.id} aria-labelledby={id}>
      <h4 id={id}>
        {excerpt(group)}
        {showId && <span className="ms-muted"> · {group.id}</span>}
      </h4>
      <p className="ms-muted">
        {group.withdrawn
          ? 'Withdrawn v' + group.revision
          : group.revision
            ? 'Current v' + group.revision
            : 'Unavailable'}
        {' · '}
        {unknown
          ? count + (count === 1 ? ' known pin' : ' known pins') + ' · ' + unknown + ' unknown'
          : count === stages && stages > 1
            ? 'All ' + stages + ' stages'
            : 'Pinned on ' + count + ' of ' + stages + ' stages'}
        {mixed && ' · Mixed versions'}
        {group.launchRevision && ' · Launched with v' + group.launchRevision}
      </p>
      {lines.slice(0, split)}
      {split < lines.length && (
        <details>
          <summary>{more}</summary>
          {lines.slice(split)}
        </details>
      )}
    </article>
  )
}

export default function ProgressPins({ p, run, open }: Props) {
  const data = useMemo(() => missionPinStatus(p, run), [p, run])
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  const fallback = useRef<HTMLSelectElement | null>(null)
  const [expanded, expand] = useState(false)
  useLayoutEffect(() => {
    if (!data) expand(false)
    else if (expanded) panel.current?.focus()
  }, [expanded, !!data])
  useLayoutEffect(() => {
    if (fallback.current && document.activeElement === document.body) {
      const target = panel.current ?? button.current ?? fallback.current
      fallback.current = null
      target.focus()
    }
  })
  if (!data) return null
  const { groups, stages, unavailable } = data
  const common =
    stages > 1 && data.open
      ? groups.filter((g) => g.rows.length === stages && g.rows.every((r) => r.revision)).length
      : 0
  const labels = new Map<string, number>()
  if (expanded) for (const g of groups) labels.set(excerpt(g), (labels.get(excerpt(g)) ?? 0) + 1)
  return (
    <div
      className="ms-pins"
      onFocus={(event) => {
        fallback.current =
          event.currentTarget.closest('.missions')?.querySelector<HTMLSelectElement>('.ms-picker select') ??
          null
      }}
      onBlur={() => {
        fallback.current = null
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !expanded) return
        event.preventDefault()
        expand(false)
        button.current?.focus()
      }}
    >
      <button
        type="button"
        className="mp-toggle"
        aria-label="Decision status"
        ref={button}
        aria-expanded={expanded}
        aria-controls={expanded ? id : undefined}
        aria-describedby={id + '-count'}
        onClick={() => expand(!expanded)}
      >
        <BookOpenCheck size={15} aria-hidden="true" />
        <strong>Decision status{groups.length ? ' (' + groups.length + ')' : ''}</strong>
        <span
          id={id + '-count'}
          className={data.affected || unavailable.length || !data.validLaunch ? 'ms-warning' : 'ms-muted'}
          role="status"
        >
          {!!common && <span className="ms-muted">{common} shared by all · </span>}
          {summaryLabel(data)}
        </span>
        <ChevronDown size={15} aria-hidden="true" />
      </button>
      {expanded && (
        <section ref={panel} id={id} aria-label="Required decisions by stage" tabIndex={0}>
          <p className="ms-muted">
            Choose a stage to review it. Totals count each open stage once and exclude indirect waits.
          </p>
          {!data.validLaunch && <p className="ms-warning">Original decision requirements unavailable.</p>}
          {!!unavailable.length && (
            <p className="ms-warning">
              Requirements unknown for {unavailable.length === 1 ? 'stage' : 'stages'}{' '}
              {unavailable.join(', ')}.
            </p>
          )}
          {groups.map((g) => (
            <Decision
              key={g.id}
              group={g}
              stages={stages}
              unknown={unavailable.length}
              open={open}
              showId={!g.text || labels.get(excerpt(g))! > 1}
            />
          ))}
        </section>
      )}
    </div>
  )
}
