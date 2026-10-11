import { useId } from 'react'
import { BookOpenText } from 'lucide-react'
import { accountId } from '../../server/accounts/routing.mjs'
import { completedAttempt, identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { unique } from '../records'
import type { Log, Panel, Project } from '../types'
import { usePanel } from './context'
import { textAt, validRevision } from './decisionHistory'
import { date } from './format'
import { Head } from './Panel'

type Entry = NonNullable<Log['lookup']>['entries'][number]

// The recorded Relay IDs select the run. Time can only disqualify it.
// The current assignee and the most recent attempt may both have changed.
function assignmentLink(p: Project, event: Log) {
  const owner = event.lookupOwner
  if (!owner) return
  const proof = completedAttempt(p, { ...owner, worker: event.worker })
  if (!proof) return
  const { task, attempt: run } = proof
  if (
    task.planOnly ||
    typeof task.title !== 'string' ||
    !task.title.trim() ||
    accountId(run) !== owner.accountId ||
    event.at < run.startedAt ||
    event.at > run.endedAt
  )
    return
  return {
    title: task.title,
    panel: {
      kind: 'task',
      id: task.id,
      tab: 'attempt',
      source: run.id,
      worker: run.worker,
      expectedRun: { turn: owner.turn, accountId: owner.accountId },
    },
  }
}

function receipt(p: Project, ref: Panel['lookupEvent'], history?: Log[]) {
  if (!ref || !identifier(ref.id) || !identifier(ref.worker) || !timestamp(ref.at)) return
  // Only Activity has the longer history. A conflict in the recent
  // snapshot must never be resolved by looking in the older cache.
  if (!Array.isArray(p.events)) return
  const recent = p.events.some((event) => event?.id === ref.id)
  const event = unique(recent ? p.events : (history ?? []), ref.id)
  const worker = unique(p.workers, ref.worker)
  if (
    !worker ||
    event?.kind !== 'lookup' ||
    event.at !== ref.at ||
    event.worker !== ref.worker ||
    event.lookup?.project !== p.id
  )
    return
  const { entries } = event.lookup
  if (
    !Array.isArray(entries) ||
    entries.length > 5 ||
    !entries.every(
      (row) =>
        identifier(row?.id) &&
        Number.isSafeInteger(row.at) &&
        validRevision(row.revision) &&
        (row.kind === 'decision' || row.kind === 'finding') &&
        typeof row.truncated === 'boolean',
    ) ||
    new Set(entries.map((row) => row.id)).size !== entries.length
  )
    return
  const rows = []
  for (const entry of entries) {
    const row = resolveEntry(p, entry)
    if (!row) return
    rows.push(row)
  }
  const duplicate = p.workers.some((other) => other !== worker && other?.name === worker.name)
  return {
    agent: duplicate ? worker.name + ' · ' + worker.id : worker.name,
    at: event.at,
    rows,
    assignment: assignmentLink(p, event),
  }
}

const validText = (text?: string): text is string => !!text?.trim() && !/[\ud800-\udfff]/u.test(text)

function resolveEntry(p: Project, entry: Entry) {
  const { id, at, revision, kind, truncated, range } = entry
  const decision = kind === 'decision'
  const source = unique(p.notes ?? [], id)
  const sameKind = source?.decision === decision || (!decision && source?.decision === undefined)
  const note = source?.at === at && sameKind ? source : undefined
  const current = note?.revision ?? 1
  // An edited finding has no historical text. Its current version can
  // still be opened separately, but never use it to reconstruct a passage.
  const latest = textAt(note, current)
  const canOpen = current >= revision && validText(latest)
  const original = current === revision ? latest : decision ? textAt(note, revision) : undefined
  const available = validText(original)
  if (available && !truncated && original.length > 2048) return
  let text = available ? original : undefined
  if (range !== undefined) {
    if (!truncated || !range || Array.isArray(range)) return
    const { start, end } = range
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end <= start ||
      end - start > 2048
    )
      return
    if (text !== undefined) {
      if (end > text.length || (start === 0 && end === text.length)) return
      text = text.slice(start, end)
      // UTF-16 offsets must not bisect a surrogate pair.
      if (/[\ud800-\udfff]/u.test(text)) return
    }
  } else if (truncated) text = undefined
  return { entry, current, withdrawn: note?.withdrawn, canOpen, available, text }
}

function ReturnedEntry({ row }: { row: NonNullable<ReturnType<typeof resolveEntry>> }) {
  const { open } = usePanel()
  const description = useId()
  const { entry, current, withdrawn, canOpen, available, text } = row
  const { id, revision, kind, truncated, range } = entry
  return (
    <article className="rd-box rd-outline">
      <div className="rd-inline rd-wrap">
        <span className="rd-pill">
          {kind === 'decision' ? 'Decision' : 'Finding'} · v{revision}
        </span>
        {withdrawn ? (
          <span>Since withdrawn</span>
        ) : (
          validRevision(current) && current > revision && <span>Revised · now v{current}</span>
        )}
      </div>
      <bdi id={description} className="rd-muted">
        {id}
      </bdi>
      {truncated && (
        <p className="rd-muted">Excerpt only.{!range && ' The exact passage wasn’t recorded.'}</p>
      )}
      {text !== undefined ? (
        <p className="rd-copy" dir="auto">
          {text}
        </p>
      ) : (
        !available && <p className="rd-muted">This version is unavailable.</p>
      )}
      {canOpen && (
        <button
          type="button"
          className="rd-link"
          key={current}
          aria-describedby={description}
          onClick={() => open({ kind: 'brief', id })}
        >
          View current {kind}
        </button>
      )}
    </article>
  )
}

export function LookupReceipt() {
  const { p, panel, snapshot, open, activityHistory } = usePanel()
  const current =
    !p.activityStale &&
    !p.storageHold &&
    identifier(p.id) &&
    panel.lookupEvent?.project === p.id &&
    (!('project' in panel) || panel.project === p.id) &&
    unique(snapshot?.projects ?? [], p.id) === p
  const result =
    current && panel.id === undefined ? receipt(p, panel.lookupEvent, activityHistory) : undefined
  const assignment = result?.assignment
  return (
    <>
      <Head icon={<BookOpenText size={19} />} title="Brief lookup" detail={p.name} />
      <div className="rd-body">
        {result ? (
          <>
            <div>
              <strong>
                <bdi>{result.agent}</bdi>
              </strong>{' '}
              · {date(result.at)}
              <p className="rd-muted">
                This shows what the lookup returned. It doesn’t show whether the agent used it.
              </p>
            </div>
            {assignment && (
              <div>
                <button
                  type="button"
                  className="rd-link"
                  key={JSON.stringify(assignment)}
                  onClick={() => open(assignment.panel)}
                >
                  <span>
                    Open task attempt · <bdi>{assignment.title}</bdi>
                  </span>
                </button>
              </div>
            )}
            {!result.rows.length && <p>No matches returned.</p>}
            {result.rows.map((row) => (
              <ReturnedEntry key={row.entry.id} row={row} />
            ))}
          </>
        ) : (
          <p role="status">This lookup receipt is unavailable.</p>
        )}
        {current && !(result?.rows.length === 1 && result.rows[0].canOpen) && (
          <button type="button" className="rd-btn" onClick={() => open({ kind: 'brief' })}>
            Open project brief
          </button>
        )}
      </div>
    </>
  )
}
