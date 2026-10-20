import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpenText, CirclePlus, ExternalLink, Pencil, Share2 } from 'lucide-react'
import { eligibleEntry } from '../../server/finding-guidance.mjs'
import { GuidanceLink } from './GuidanceLink'
import { FindingGuidance } from './FindingGuidance'
import { Avatar } from '../Avatar'
import { agentLabels } from '../agentLabel'
import { answerSources } from './peerAnswerSource'
import { DecisionHistory } from '../decision-gates'
import { by as byId, label as name } from '../model'
import { unique, uniqueById } from '../records'
import { usePanel } from './context'
import { Head } from './Panel'
import { LookupReceipt } from './LookupReceipt'
import { BriefEditor } from './BriefEditor'
import { date } from './format'
import type { Note } from '../types'
import { noteShares, SharedReceipts } from './ShareNote'
import { NoteEditor, NoteSourceGuard } from './NoteEditor'

export function Brief() {
  const { panel } = usePanel()
  return panel.lookupEvent !== undefined ? <LookupReceipt /> : <ProjectBrief />
}

function ProjectBrief() {
  const { p, panel, open, snapshot, busy } = usePanel()
  const sources = useMemo(() => answerSources(p), [p])
  const labels = useMemo(() => agentLabels(p.workers), [p.workers])
  const shares = noteShares(p, snapshot?.projects)
  const [note, setNote] = useState<Note | 'new'>()
  const [finding, setFinding] = useState<Note>()
  const origin = useRef<{ button: HTMLButtonElement; source: Note } | null>(null)
  const locked = !!note || !!finding
  const canPin =
    !locked &&
    !busy &&
    !p.demo &&
    !p.activityStale &&
    !p.storageHold &&
    !!p.id?.trim() &&
    snapshot &&
    unique(snapshot.projects, p.id) === p &&
    uniqueById(p.workers).some((worker) => !worker.archived)
  const notes = uniqueById(p.notes)
  const pending = new Set(
    notes.filter(
      (n) => typeof n.suggestedGuidance === 'string' && n.suggestedGuidance.trim() && eligibleEntry(n, false),
    ),
  )
  const prefix = useId()
  const cursor = useRef(panel.id)
  const jump = useRef<HTMLButtonElement>(null)
  const add = useRef<HTMLButtonElement>(null)

  function issueSource(n: Note, worker: string, id: string) {
    const issue = sources.issues.get(id)
    const asker = sources.workers.get(worker)
    const unavailable = (
      <span key={id} className="rd-muted">
        Source unavailable.
      </span>
    )
    // Older notes without a chat source can still open the missing-issue
    // placeholder. Never let an ambiguous ID resolve to the first issue.
    if (!asker || !id || (issue ? issue.worker !== worker : sources.issues.has(id) || n.source))
      return unavailable
    const label = labels.get(worker) ?? asker.name
    let caption = <bdi>{label}</bdi>
    let key = id
    if (issue && (('peerQuestion' in issue && issue.peerQuestion === true) || issue.message)) {
      const { proof, note } = sources.peer(issue)
      if (!proof || note?.id !== n.id) return unavailable
      const { specialist, q, reply } = proof
      key = JSON.stringify([p.id, id, q.id, q.from, q.to, q.task, reply?.id, n.source])
      caption = (
        <>
          <bdi>{label}</bdi> asked <bdi>{labels.get(specialist.id) ?? specialist.name}</bdi> · You answered
        </>
      )
    }
    return (
      <button
        type="button"
        key={key}
        className="rd-link"
        style={{ alignSelf: 'flex-start', maxWidth: '100%', textAlign: 'left' }}
        onClick={() => open({ kind: 'issue', id })}
      >
        <Avatar skin={asker.skin} size={18} />
        <span style={{ overflowWrap: 'anywhere' }}>{caption} · View source</span>
        <ExternalLink size={12} />
      </button>
    )
  }

  function actions(n: Note, index: number) {
    const share = shares.available.has(n)
    const pin = canPin && eligibleEntry(n, true)
    if (!share && !pin) return null
    return (
      <div className="rd-inline rd-wrap">
        {share && (
          <button
            type="button"
            className="rd-link rd-share-note"
            disabled={locked}
            onClick={() => open({ kind: 'shareNote', id: n.id })}
          >
            <Share2 size={13} /> Share passage
          </button>
        )}
        {pin && (
          <button
            type="button"
            key={JSON.stringify([n.at, n.revision ?? 1])}
            className="rd-link rd-share-note"
            aria-describedby={prefix + index}
            onClick={() =>
              open({ kind: 'task', decisionPin: { project: p.id, id: n.id, revision: n.revision ?? 1 } })
            }
          >
            <CirclePlus size={13} aria-hidden /> Create task with decision
          </button>
        )}
      </div>
    )
  }

  function nextRule(after = cursor.current) {
    // Start after the last source even if its suggestion has since been resolved.
    const index = notes.findIndex((n) => n.id === after)
    const next = notes.find((n, i) => i > index && pending.has(n)) ?? notes.find((n) => pending.has(n))
    if (locked || !next) return
    const id = prefix + notes.indexOf(next)
    const details = document.getElementById(id + '-suggestion')
    if (details instanceof HTMLDetailsElement) details.open = true
    const review = document.getElementById(id + '-review')
    review?.focus({ preventScroll: true })
    review?.scrollIntoView({ block: 'center' })
  }

  useLayoutEffect(() => {
    if (!finding && origin.current) {
      const { button, source } = origin.current
      const resolved = source.suggestedGuidance && !notes.some((n) => n.id === source.id && pending.has(n))
      if (button.isConnected && !(resolved && jump.current)) button.focus()
      else (jump.current ?? add.current)?.focus()
      origin.current = null
    }
  }, [finding])
  // Keep the same editor mounted when a second tab removes the note.
  // The stale form stays readable so the author can recover their draft.
  const editing = note && note !== 'new' ? note : undefined
  const rows = editing && !notes.some((n) => n.id === editing.id) ? [editing, ...notes] : notes
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    anchor.current?.scrollIntoView({ block: 'center' })
  }, [panel.id])
  return (
    <>
      <Head
        icon={<BookOpenText size={19} />}
        title="Project brief"
        detail={p.name}
        actions={
          pending.size > 0 && (
            <button
              type="button"
              className="rd-btn rd-mini"
              ref={jump}
              onClick={() => nextRule()}
              disabled={locked}
              aria-label={`Next rule (${pending.size}) · Pending suggestions`}
            >
              Next rule ({pending.size})
            </button>
          )
        }
      />
      <div className="rd-body">
        <BriefEditor key={p.id} />
        <div className="rd-divider" />
        <div className="rd-inline rd-space">
          <h3 className="rd-title">Decisions &amp; findings</h3>
          <button
            className="rd-icon"
            ref={add}
            title="Add finding"
            disabled={locked}
            onClick={() => setNote('new')}
          >
            <CirclePlus size={18} />
          </button>
        </div>
        {finding && <FindingGuidance finding={finding} exit={() => setFinding(undefined)} />}
        {note === 'new' && <NoteEditor text="" exit={() => setNote(undefined)} />}
        {notes.length !== p.notes.length && (
          <p className="rd-muted">Entries with missing or duplicate IDs are unavailable.</p>
        )}
        {!p.notes.length && !rows.length && note !== 'new' && (
          <p className="rd-muted">Bookmark a thread response or add a finding here.</p>
        )}
        {rows.map((n, index) =>
          editing?.id === n.id ? (
            <NoteEditor note={editing} key={n.id} text={editing.text} exit={() => setNote(undefined)} />
          ) : (
            <div
              key={n.id}
              ref={n.id === panel.id ? anchor : null}
              onFocusCapture={() => {
                cursor.current = n.id
              }}
              className={'rd-box ' + (n.id === panel.id ? 'rd-suggest' : 'rd-outline')}
            >
              <div className="rd-inline">
                <span className="rd-pill">
                  {n.decision
                    ? (n.withdrawn ? 'Withdrawn' : 'Decision') + ' · v' + (n.revision ?? 1)
                    : 'Finding' + ((n.revision ?? 1) > 1 ? ' · v' + n.revision : '')}
                </span>
                <span className="rd-muted rd-fill">{date(n.updatedAt ?? n.at)}</span>
                {!n.withdrawn && (
                  <button className="rd-icon" title="Edit note" disabled={locked} onClick={() => setNote(n)}>
                    <Pencil size={14} />
                  </button>
                )}
              </div>
              {n.withdrawn ? (
                <p className="rd-muted">
                  Removed from the shared brief. Earlier versions remain available for review.
                </p>
              ) : (
                <p id={prefix + index} className="rd-copy">
                  {n.text}
                </p>
              )}
              {!n.withdrawn && typeof n.text === 'string' && /[\uD800-\uDFFF]/u.test(n.text) && (
                <p className="rd-muted">
                  This entry has an incomplete character. Edit the text so agents can find it in project
                  lookup.
                </p>
              )}
              {n.decision && n.guidanceSource && <GuidanceLink p={p} open={open} source={n.guidanceSource} />}
              {n.decision && <DecisionHistory p={p} note={n} open={open} />}
              {n.sources?.length
                ? n.sources.map(({ worker, issue }) => issueSource(n, worker, issue))
                : !!n.worker &&
                  (n.issue ? (
                    issueSource(n, n.worker, n.issue)
                  ) : (
                    <NoteSourceGuard note={n}>
                      <button
                        className="rd-link"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() => open({ kind: 'thread', id: n.worker, source: n.source })}
                      >
                        <Avatar skin={byId(p, n.worker)?.skin} size={18} />
                        {name(p, n.worker)} · View source
                        <ExternalLink size={12} />
                      </button>
                    </NoteSourceGuard>
                  ))}
              {pending.has(n) && (
                <details className="rd-output" id={prefix + index + '-suggestion'}>
                  <summary>Suggested rule · Pending review</summary>
                  <p className="rd-copy" dir="auto">
                    {n.suggestedGuidance}
                  </p>
                </details>
              )}
              {eligibleEntry(n, false) && (
                <div className="rd-inline rd-space">
                  <button
                    type="button"
                    className="rd-link"
                    disabled={locked}
                    id={prefix + index + '-review'}
                    aria-describedby={prefix + index}
                    onClick={(e) => {
                      origin.current = { button: e.currentTarget, source: n }
                      setFinding(n)
                    }}
                  >
                    {pending.has(n) ? 'Review suggestion' : 'Propose guidance'}
                  </button>
                  {pending.has(n) && pending.size > 1 && (
                    <button
                      type="button"
                      className="rd-link"
                      disabled={locked}
                      onClick={() => nextRule(n.id)}
                    >
                      Next rule
                    </button>
                  )}
                </div>
              )}
              {actions(n, index)}
              {!note && <SharedReceipts rows={shares.receipts.get(n)} />}
            </div>
          ),
        )}
        {!note && <SharedReceipts rows={shares.receipts.get(undefined)} removed />}
      </div>
    </>
  )
}
