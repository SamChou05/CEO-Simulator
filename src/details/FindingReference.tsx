import { useEffect, useRef, useState } from 'react'
import { BookOpenText, ChevronRight } from 'lucide-react'
import { activeFindings, resolveFindingSource, type FindingEvidence } from '../../server/evidence.mjs'
import { replyDigest } from '../digest'
import type { Note, Project, TaskEvidence } from '../types'
import { usePanel } from './context'
import { originalOffset } from './ReplyReference'

// A digest is valid only for the exact text displayed when the user chose it.
function useProof(text?: string) {
  const [proof, setProof] = useState<{ text: string; digest?: string }>()
  useEffect(() => {
    if (!text) {
      setProof(undefined)
      return
    }
    let live = true
    const finish = (digest?: string) => {
      if (live) setProof({ text, digest })
    }
    replyDigest(text).then(finish, () => finish())
    return () => {
      live = false
    }
  }, [text])
  return proof?.text === text ? proof : undefined
}

export type FindingStatus = 'current' | 'checking' | 'unavailable' | number

// A newer revision can be opened as such, never as the version attached.
export function useFindingStatus(p: Project, evidence?: TaskEvidence | null): FindingStatus | undefined {
  const finding = evidence?.kind === 'finding' ? evidence : undefined
  const ref = finding?.source
  const note = ref?.project === p.id ? activeFindings(p).find((n) => n.id === ref.note) : undefined
  const original = finding && note && resolveFindingSource(p, finding)?.text
  const proof = useProof(original)
  if (!finding) return
  if (!note) return 'unavailable'
  const revision = note.revision ?? 1
  if (revision > finding.source.revision) return revision
  if (!original) return 'unavailable'
  if (!proof) return 'checking'
  return proof.digest === finding.source.digest ? 'current' : 'unavailable'
}

export function FindingCitation({ evidence, status }: { evidence: FindingEvidence; status?: FindingStatus }) {
  const { p, open } = usePanel()
  const local = useFindingStatus(p, status === undefined ? evidence : undefined)
  const state = status ?? local
  const { note, revision, start, end } = evidence.source
  return (
    <div className="rd-stack rd-tight rd-muted">
      <span>
        Finding v{revision} · UTF-16 [{start}, {end})
      </span>
      {state === 'current' || typeof state === 'number' ? (
        <>
          {typeof state === 'number' && <span>Historical excerpt · The finding is now v{state}.</span>}
          <button
            className="rd-link"
            type="button"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => open({ kind: 'brief', id: note })}
          >
            {state === 'current' ? 'Open finding' : 'Open current finding'}
            <ChevronRight size={13} />
          </button>
        </>
      ) : (
        <span role="status">
          {state === 'checking'
            ? 'Checking finding…'
            : 'Historical excerpt · Original finding changed or unavailable.'}
        </span>
      )}
    </div>
  )
}

type Selection = Pick<Note, 'id' | 'text' | 'revision'>

function Picker({
  notes,
  cancel,
  attach,
}: {
  notes: Note[]
  cancel: () => void
  attach: (value: FindingEvidence) => void
}) {
  const { p } = usePanel()
  const [chosen, select] = useState<Selection>()
  const [error, setError] = useState('')
  const field = useRef<HTMLTextAreaElement>(null)
  const note =
    chosen &&
    notes.find((n) => n.id === chosen.id && n.text === chosen.text && (n.revision ?? 1) === chosen.revision)
  const proof = useProof(note?.text)

  function accept(full: boolean) {
    if (!note || !field.current || !proof?.digest) return
    const start = full ? 0 : originalOffset(note.text, field.current.selectionStart)
    const end = full ? note.text.length : originalOffset(note.text, field.current.selectionEnd)
    const source = {
      project: p.id,
      note: note.id,
      revision: note.revision ?? 1,
      start,
      end,
      digest: proof.digest,
    }
    const text = note.text.slice(start, end)
    const evidence: FindingEvidence = { kind: 'finding', text, source, edited: false }
    try {
      if (text.trim() && resolveFindingSource(p, evidence)) return attach(evidence)
      setError('Select nonblank text with complete characters.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Choose a shorter selection.')
    }
    field.current.focus()
  }
  return (
    <div
      className="rd-box rd-stack rd-tight"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          cancel()
        }
      }}
    >
      <label className="rd-field">
        Saved finding
        <select
          autoFocus
          value={note?.id ?? ''}
          onChange={(event) => {
            const selected = notes.find((n) => n.id === event.target.value)
            select(selected && { id: selected.id, text: selected.text, revision: selected.revision ?? 1 })
            setError('')
          }}
        >
          <option value="">Choose a finding</option>
          {notes.map((n, i) => (
            <option value={n.id} key={n.id}>
              {i + 1}. {n.text.slice(0, 80)} · v{n.revision ?? 1}
            </option>
          ))}
        </select>
      </label>
      {chosen && !note && <span role="alert">The finding changed or is unavailable. Choose again.</span>}
      {note && (
        <>
          <p className="rd-muted">
            Select a passage or attach the full finding as an untrusted reference for this assignment.
          </p>
          <textarea
            key={note.id}
            aria-label="Original finding"
            readOnly
            spellCheck={false}
            rows={5}
            ref={field}
            value={note.text}
          />
          {proof && !proof.digest && (
            <span role="alert">The finding could not be checked. Try localhost or HTTPS.</span>
          )}
          {error && (
            <span className="rd-warn" role="alert">
              {error}
            </span>
          )}
        </>
      )}
      <div className="rd-inline rd-wrap">
        <button type="button" className="rd-btn rd-mini" onClick={cancel}>
          Cancel
        </button>
        {note && (
          <>
            <button
              type="button"
              className="rd-btn rd-mini"
              disabled={!proof?.digest}
              onClick={() => accept(true)}
            >
              Attach full finding
            </button>
            <button
              type="button"
              className="rd-primary rd-mini"
              disabled={!proof?.digest}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => accept(false)}
            >
              Attach selection
            </button>
          </>
        )}
      </div>
    </div>
  )
}

export function useFindingPicker(enabled: boolean, attach: (value: FindingEvidence) => void) {
  const { p } = usePanel()
  const [choosing, setChoosing] = useState(false)
  const notes = enabled ? activeFindings(p) : []
  const cancel = () => setChoosing(false)
  return {
    pending: enabled && choosing,
    control:
      enabled &&
      (choosing ? (
        <Picker
          notes={notes}
          cancel={cancel}
          attach={(value) => {
            attach(value)
            cancel()
          }}
        />
      ) : (
        notes.length > 0 && (
          <button
            type="button"
            className="rd-link"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => setChoosing(true)}
          >
            <BookOpenText size={14} /> Attach saved finding
          </button>
        )
      )),
  }
}
