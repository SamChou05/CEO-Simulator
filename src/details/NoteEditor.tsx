import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Trash2 } from 'lucide-react'
import type { Note, Project } from '../types'
import { replyDigest } from '../digest'
import { usePanel } from './context'
import { submit, value } from './Panel'
import { done } from './TaskRows'

function chatItem(p: Project, worker?: string, source?: string) {
  if (!worker || !source) return
  const matches = p.workers.filter((w) => w.id === worker)
  if (matches.length !== 1) return
  const items = matches[0].chat.filter((c) => c.id === source)
  if (items.length === 1) return items[0]
}

// Never use a previous hash while a refreshed body is being checked.
function useChatDigest(text?: string) {
  const [proof, setProof] = useState<{ text: string; hash: string | null }>()
  useEffect(() => {
    if (text === undefined) return
    let live = true
    const finish = (hash: string | null) => {
      if (live) setProof({ text, hash })
    }
    replyDigest(text).then(finish, () => finish(null))
    return () => {
      live = false
    }
  }, [text])
  return proof && proof.text === text ? proof.hash : undefined
}

// Only Chat bookmarks carry this proof. Keep issue and legacy links usable.
export function NoteSourceGuard({ note, children }: { note: Note; children: ReactNode }) {
  const { p } = usePanel()
  const item = chatItem(p, note.worker, note.source)
  const digest = useChatDigest(note.sourceDigest ? item?.text : undefined)
  if (!note.source || note.issue) return children
  if (!item) return <span className="rd-muted">Original chat item unavailable.</span>
  if (note.sourceDigest === undefined && note.sourceRole === undefined && note.sourceAt === undefined)
    return (
      <>
        {children}
        <span className="rd-muted">Original version unverified.</span>
      </>
    )
  if (note.sourceDigest && digest === undefined) return <span className="rd-muted">Checking source…</span>
  if (!digest || digest !== note.sourceDigest || note.sourceRole !== item.role || note.sourceAt !== item.at)
    return <span className="rd-muted">Original chat item changed or could not be verified.</span>
  return children
}

export function NoteEditor({
  note,
  text,
  worker,
  source,
  exit,
}: {
  note?: Note
  text: string
  worker?: string
  source?: string
  exit: () => void
}) {
  const { run, busy, p } = usePanel()
  const form = useRef<HTMLFormElement>(null)
  const [sending, setSending] = useState(false)
  const [changedText, setChangedText] = useState(false)
  const [decision, setDecision] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const item = chatItem(p, worker, source)
  const [initial] = useState(() => ({
    text,
    worker,
    source,
    sourceRole: item?.role,
    sourceAt: item?.at,
    expectedSuggestion: note?.suggestedGuidance,
    revision: note ? (note.revision ?? 1) : undefined,
  }))
  const expectedRevision = initial.revision
  const sourceDigest = useChatDigest(initial.source ? initial.text : undefined)
  const matches = note ? p.notes.filter((n) => n.id === note.id) : []
  const current = matches[0]
  const changed =
    note &&
    (matches.length !== 1 ||
      expectedRevision !== (current.revision ?? 1) ||
      initial.expectedSuggestion !== current.suggestedGuidance)
  const sourceChanged =
    initial.source &&
    (worker !== initial.worker ||
      source !== initial.source ||
      !item ||
      item.text !== initial.text ||
      item.at !== initial.sourceAt ||
      item.role !== initial.sourceRole ||
      sourceDigest === null)
  const same = (n: Pick<Note, 'worker' | 'source'>) => n.worker === worker && n.source === source
  const bookmarked = source && p.notes.some((n) => same(n) || n.sources?.some(same))
  const blocked =
    busy || sending || !!changed || !!bookmarked || !!sourceChanged || (!!initial.source && !sourceDigest)
  async function send(type: 'note' | 'deleteNote', data: Record<string, unknown>) {
    if (blocked) return
    setSending(true)
    const saved = await run(
      type,
      initial.expectedSuggestion === undefined
        ? data
        : { ...data, expectedSuggestion: initial.expectedSuggestion },
    )
    // Chat can switch to another bookmark before the request returns.
    if (!form.current) return
    setSending(false)
    if (saved) exit()
  }
  const references = note?.decision
    ? p.tasks.filter((t) => !done(t) && t.decisionRefs?.some((ref) => ref.id === note.id)).length
    : 0
  return (
    <form
      ref={form}
      aria-busy={sending}
      data-workspace-draft={changedText || decision ? 'finding' : undefined}
      className="rd-stack rd-tight rd-box"
      onSubmit={submit((fields) => {
        void send('note', {
          id: note?.id,
          text: value(fields, 'text'),
          worker,
          source,
          sourceDigest,
          sourceRole: initial.sourceRole,
          sourceAt: initial.sourceAt,
          expectedRevision,
          decision: fields.has('decision'),
        })
      })}
    >
      <label className="rd-field">
        {note ? 'Edit ' + (note.decision ? 'decision' : 'finding') : 'Save to project brief'}
        <textarea
          required
          readOnly={sending}
          name="text"
          rows={3}
          defaultValue={initial.text}
          onChange={(event) => setChangedText(event.target.value !== initial.text)}
          autoFocus
          placeholder="Keep a concise, reusable finding…"
        />
      </label>
      {!note && (
        <label className="rd-check">
          <input
            type="checkbox"
            name="decision"
            disabled={sending}
            onChange={(event) => setDecision(event.target.checked)}
          />
          <span>Record as a decision that tasks can require</span>
        </label>
      )}
      {initial.expectedSuggestion && (
        <p className="rd-warn">Changing or removing this finding also clears its suggested rule.</p>
      )}
      {note?.decision && (
        <div className="rd-muted">
          {references
            ? references +
              (references === 1 ? ' open assignment uses' : ' open assignments use') +
              ' this decision. Changes hold future starts and require review of active results. '
            : ''}
          {confirm
            ? 'Withdrawal keeps previous versions and removes this decision from future prompts.'
            : 'Edits keep earlier versions.'}
        </div>
      )}
      {changed && (
        <span role="alert">
          This {note.decision ? 'decision' : 'finding'} {current ? 'changed' : 'was removed'} while you were
          editing. Copy your draft before closing.
        </span>
      )}
      {sourceChanged ? (
        <span role="alert">
          The original chat item changed or could not be verified. Copy your draft and reopen the item.
        </span>
      ) : bookmarked ? (
        <span role="alert">This chat item is already in the brief. Copy your draft before closing.</span>
      ) : null}
      <div className="rd-inline rd-wrap">
        {note &&
          (confirm ? (
            <button
              type="button"
              className="rd-danger rd-mini"
              disabled={blocked}
              onClick={() => send('deleteNote', { id: note.id, expectedRevision })}
            >
              {note.decision ? 'Confirm withdrawal' : 'Confirm removal'}
            </button>
          ) : (
            <button
              type="button"
              className="rd-icon"
              disabled={blocked}
              onClick={() => setConfirm(true)}
              title={note.decision ? 'Withdraw decision' : 'Delete note'}
            >
              <Trash2 size={14} />
            </button>
          ))}
        <span className="rd-fill" />
        <button className="rd-btn rd-mini" type="button" disabled={sending} onClick={exit}>
          Cancel
        </button>
        <button className="rd-primary rd-mini" disabled={blocked}>
          Save
        </button>
      </div>
    </form>
  )
}
