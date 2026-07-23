import { useLayoutEffect, useRef, useState } from 'react'
import { BookOpenText, CirclePlus, ExternalLink, Pencil } from 'lucide-react'
import { Avatar } from '../Avatar'
import { DecisionHistory } from '../decision-gates'
import { by as byId, label as name } from '../model'
import { usePanel } from './context'
import { submit, Head, Block } from './Panel'
import { date } from './format'
import type { Note } from '../types'
import { NoteEditor, NoteSourceGuard } from './NoteEditor'

export function Brief() {
  const { p, panel, run, open, busy } = usePanel()
  const [edit, setEdit] = useState(!Object.values(p.brief).some(Boolean))
  const [note, setNote] = useState<Note | 'new'>()
  // Keep the same editor mounted when a second tab removes the note.
  // The stale form stays readable so the author can recover their draft.
  const editing = note && note !== 'new' ? note : undefined
  const rows = editing && !p.notes.some((n) => n.id === editing.id) ? [editing, ...p.notes] : p.notes
  const anchor = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    anchor.current?.scrollIntoView({ block: 'center' })
  }, [panel.id])
  return (
    <>
      <Head icon={<BookOpenText size={19} />} title="Project brief" detail={p.name} />
      <div className="rd-body">
        <div className="rd-inline rd-space">
          <h3 className="rd-title">Shared context</h3>
          {!edit && (
            <button className="rd-btn rd-mini" onClick={() => setEdit(true)}>
              <Pencil size={13} />
              Edit
            </button>
          )}
        </div>
        <p className="rd-muted">
          Each assignment includes the brief and recent decisions. Save focused findings to keep context
          useful.
        </p>
        {edit ? (
          <form
            className="rd-stack"
            onSubmit={submit((data) => run('brief', Object.fromEntries(data), () => setEdit(false)))}
          >
            <label className="rd-field">
              Goals
              <textarea
                name="goals"
                rows={3}
                defaultValue={p.brief.goals}
                placeholder="What should this project deliver?"
              />
            </label>
            <label className="rd-field">
              Constraints
              <textarea
                name="constraints"
                rows={3}
                defaultValue={p.brief.constraints}
                placeholder="When should agents ask for a decision?"
              />
            </label>
            <label className="rd-field">
              Conventions
              <textarea
                name="conventions"
                rows={3}
                defaultValue={p.brief.conventions}
                placeholder="Standards for implementation and testing"
              />
            </label>
            <div className="rd-inline">
              <button type="button" className="rd-btn" onClick={() => setEdit(false)}>
                Cancel
              </button>
              <button className="rd-primary rd-fill" disabled={busy}>
                Save brief
              </button>
            </div>
          </form>
        ) : (
          <div className="rd-stack">
            <Block label="Goals" text={p.brief.goals || 'No goals yet.'} />
            <Block label="Constraints" text={p.brief.constraints || 'No constraints yet.'} />
            <Block label="Conventions" text={p.brief.conventions || 'No conventions yet.'} />
          </div>
        )}
        <div className="rd-divider" />
        <div className="rd-inline rd-space">
          <h3 className="rd-title">Decisions &amp; findings</h3>
          <button className="rd-icon" title="Add finding" disabled={!!note} onClick={() => setNote('new')}>
            <CirclePlus size={18} />
          </button>
        </div>
        {note === 'new' && <NoteEditor text="" exit={() => setNote(undefined)} />}
        {!rows.length && note !== 'new' && (
          <p className="rd-muted">Bookmark a thread response or add a finding here.</p>
        )}
        {rows.map((n) =>
          editing?.id === n.id ? (
            <NoteEditor note={editing} key={n.id} text={editing.text} exit={() => setNote(undefined)} />
          ) : (
            <div
              key={n.id}
              ref={n.id === panel.id ? anchor : null}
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
                  <button className="rd-icon" title="Edit note" disabled={!!note} onClick={() => setNote(n)}>
                    <Pencil size={14} />
                  </button>
                )}
              </div>
              {n.withdrawn ? (
                <p className="rd-muted">
                  Removed from the shared brief. Earlier versions remain available for review.
                </p>
              ) : (
                <p className="rd-copy">{n.text}</p>
              )}
              {n.decision && <DecisionHistory p={p} note={n} open={open} />}
              {n.sources?.length
                ? n.sources.map(({ worker, issue }) => (
                    <button
                      className="rd-link"
                      key={issue}
                      onClick={() => open({ kind: 'issue', id: issue })}
                    >
                      <Avatar skin={byId(p, worker)?.skin} size={18} />
                      {name(p, worker)} · View source
                      <ExternalLink size={12} />
                    </button>
                  ))
                : !!n.worker && (
                    <NoteSourceGuard note={n}>
                      <button
                        className="rd-link"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() =>
                          open(
                            n.issue
                              ? { kind: 'issue', id: n.issue }
                              : { kind: 'thread', id: n.worker, source: n.source },
                          )
                        }
                      >
                        <Avatar skin={byId(p, n.worker)?.skin} size={18} />
                        {name(p, n.worker)} · View source
                        <ExternalLink size={12} />
                      </button>
                    </NoteSourceGuard>
                  )}
            </div>
          ),
        )}
      </div>
    </>
  )
}
