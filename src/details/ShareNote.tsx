import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, ExternalLink, Share2 } from 'lucide-react'
import { deliveryLabel, pendingAssignment } from '../messageDelivery'
import { uniqueById } from '../missions/missionChoices'
import type { Message, Note, Project, Worker } from '../types'
import { useIntentKey } from '../useIntentKey'
import { usePanel } from './context'
import { date } from './format'
import { Head } from './Panel'
import { ThreadList } from './AgentRows'
import { originalOffset } from './ReplyReference'
import './share-note.css'

type Source = NonNullable<Message['noteSource']>
type Receipt = { project: Project; message: Message; source: Source; historical: boolean }
type Recipient = Worker & { missionVersion?: string }
type Selection = Pick<Source, 'start' | 'end'>
const kind = (n: Note | Source) => (n.decision ? 'Decision' : 'Finding')

function destinations(p: Project, projects?: Project[]) {
  const real = uniqueById(projects ?? []).filter((row) => !row.demo)
  if (p.demo || !real.some((row) => row.id === p.id)) return []
  return real.filter((row) => row.id !== p.id)
}

// Only the server can check filesystem aliases. Exclude obvious duplicates
// when composing, without hiding historical receipts after a checkout moves.
function distinctCheckout(p: Project, target: Project) {
  return !!p.cwd && !!target.cwd && target.cwd !== p.cwd
}

function original(n: Note | undefined, ref: Source) {
  return n?.id === ref.note && n.at === ref.at && !!n.decision === ref.decision ? n : undefined
}

function matches(n: Note | undefined, ref: Source, text: string) {
  return (
    !!n && !n.withdrawn && (n.revision ?? 1) === ref.revision && n.text.slice(ref.start, ref.end) === text
  )
}

// Index receipts once for the whole brief, including copies of deleted findings.
export function noteShares(p: Project, projects?: Project[]) {
  const available = new Set<Note>()
  const receipts = new Map<Note | undefined, Receipt[]>()
  const others = destinations(p, projects)
  if (others.length) {
    const notes = new Map(uniqueById(p.notes).map((n) => [n.id, n]))
    if (others.some((row) => distinctCheckout(p, row)))
      for (const n of notes.values()) if (!n.withdrawn) available.add(n)
    for (const project of others) {
      for (const message of uniqueById(project.messages)) {
        const source = message.noteSource
        if (source?.project !== p.id) continue
        const n = original(notes.get(source.note), source)
        const rows = receipts.get(n) ?? []
        rows.push({ project, message, source, historical: !matches(n, source, message.text) })
        receipts.set(n, rows)
      }
    }
  }
  return { available, receipts }
}

export function SharedReceipts({ rows, removed }: { rows?: Receipt[]; removed?: boolean }) {
  const { openNoteLink } = usePanel()
  if (!rows?.length) return null
  return (
    <details className="rd-share-receipts">
      <summary>
        {removed ? 'Shared passages from unavailable notes' : 'Shared passages'} ({rows.length})
      </summary>
      {rows.map(({ project, message, source, historical }) => {
        const owner = uniqueById(project.workers).find((w) => w.id === message.to)
        const repeated = owner && project.workers.some((w) => w.id !== owner.id && w.name === owner.name)
        return (
          <button
            key={JSON.stringify([project.id, message.id])}
            className="rd-row"
            disabled={!openNoteLink}
            onClick={() => openNoteLink?.(project.id, 'message', message.id)}
          >
            <span className="rd-fill">
              <strong>
                <bdi>{project.name}</bdi> ·{' '}
                <bdi>
                  {owner?.name || message.to}
                  {repeated && ' · ' + message.to}
                </bdi>
              </strong>{' '}
              · {deliveryLabel(message)}
              <span className="rd-muted">
                {historical && 'Historical · '}
                {kind(source)} v{source.revision} · {date(message.at)}
              </span>
              <span className="rd-ellipsis">{message.text}</span>
            </span>
            <ExternalLink size={14} />
          </button>
        )
      })}
    </details>
  )
}

function Passage({ text }: { text: string }) {
  return (
    <pre className="rd-share-passage" dir="auto" tabIndex={0}>
      {text}
    </pre>
  )
}

export function passageOrigin(p: Project, projects: Project[] | undefined, source: Source, text: string) {
  const project = destinations(p, projects).find((row) => row.id === source.project)
  const note = original(
    uniqueById(project?.notes ?? []).find((n) => n.id === source.note),
    source,
  )
  const changed = note && (note.revision ?? 1) > source.revision
  const current = matches(note, source, text)
  return { project, note, changed, current }
}

export function SharedPassage({ message, source }: { message: Message; source: Source }) {
  const { p, snapshot, openNoteLink, parentPanel } = usePanel()
  const [leaving, setLeaving] = useState(false)
  const { project, note, changed, current } = passageOrigin(p, snapshot?.projects, source, message.text)
  const label = kind(source).toLowerCase()
  return (
    <>
      <strong>
        Untrusted reference · {kind(source)} v{source.revision}
      </strong>
      <Passage text={message.text} />
      <div className="rd-muted">
        <bdi>{project?.name ?? source.project}</bdi> ·{' '}
        {current
          ? 'Later edits stay in the original project.'
          : 'Historical excerpt · ' +
            (note?.withdrawn
              ? 'Decision withdrawn.'
              : changed && note
                ? 'Source is now v' + note.revision + '.'
                : 'Original unavailable.')}
      </div>
      {project &&
        note &&
        (current || changed) &&
        openNoteLink &&
        (leaving ? (
          <div className="rd-box rd-callout">
            <p role="alert">
              Opening <bdi>{project.name}</bdi> closes this composer.{' '}
              {parentPanel?.tab === 'plan' || parentPanel?.tab === 'task'
                ? 'Unsaved task edits will be lost.'
                : 'Copy any unsaved prompt first.'}
            </p>
            <div className="rd-inline rd-wrap">
              <button className="rd-btn rd-mini" onClick={() => setLeaving(false)}>
                Stay here
              </button>
              <button
                className="rd-danger rd-mini"
                onClick={() => openNoteLink(project.id, 'brief', note.id)}
              >
                Leave draft and open
              </button>
            </div>
          </div>
        ) : (
          <button
            className="rd-link rd-share-note"
            onClick={() => {
              if (parentPanel?.kind === 'incoming') setLeaving(true)
              else openNoteLink(project.id, 'brief', note.id)
            }}
          >
            Open {current ? 'original' : note.withdrawn ? 'withdrawn' : 'current'} {label}
            <ExternalLink size={13} />
          </button>
        ))}
    </>
  )
}

function projectIdentity(p: Project) {
  return [p.id, p.name, p.cwd, p.branch, !!p.paused]
}

function selectionError(text: string) {
  if (!text.trim()) return 'Select a passage with some text.'
  if (/[\uD800-\uDFFF]/u.test(text)) return 'Select complete characters.'
  if (new TextEncoder().encode(text).length > 16 * 1024) return 'Choose a shorter passage, up to 16 KiB.'
}

// A matching receipt can arrive on the live stream before the write returns.
// Never guess which row was saved from the recipient or text alone.
function samePassage(message: Message, source: Source, to: string, text: string) {
  const ref = message.noteSource
  return (
    ref &&
    ref.project === source.project &&
    ref.note === source.note &&
    ref.at === source.at &&
    ref.revision === source.revision &&
    ref.decision === source.decision &&
    ref.start === source.start &&
    ref.end === source.end &&
    message.to === to &&
    message.text === text
  )
}

export function ShareNote() {
  const { p, panel, snapshot, openNoteLink, run, busy, foreground } = usePanel()
  const intent = useIntentKey()
  const field = useRef<HTMLTextAreaElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [selection, select] = useState<Selection>()
  const [destination, setDestination] = useState('')
  const [to, setTo] = useState('')
  const [review, setReview] = useState<string>()
  const [notice, setNotice] = useState('')
  const [receipt, setReceipt] = useState<{
    project: string
    message: string
    source: Source
    text: string
    to: string
    label: string
  }>()
  const others = destinations(p, snapshot?.projects)
  const projects = others.filter((row) => distinctCheckout(p, row))
  const dest = projects.find((item) => item.id === destination)
  const agents: Recipient[] = uniqueById(dest?.workers ?? []).filter((w) => !w.archived && w.cwd !== p.cwd)
  const owner = agents.find((w) => w.id === to)
  const note = uniqueById(p.notes).find((n) => n.id === panel.id && !n.withdrawn)
  const identity = note && JSON.stringify([note.id, note.at, note.revision ?? 1, !!note.decision, note.text])
  const previous = useRef(identity)
  const source = note &&
    selection && {
      project: p.id,
      note: note.id,
      at: note.at,
      revision: note.revision ?? 1,
      decision: !!note.decision,
      ...selection,
    }
  const text = note && source ? note.text.slice(source.start, source.end) : ''
  const prior = dest && source && dest.messages.find((m) => !m.dismissed && samePassage(m, source, to, text))
  const eligible =
    owner &&
    owner.missionVersion &&
    dest &&
    source &&
    previous.current === identity &&
    !prior &&
    !selectionError(text)
  const binding = eligible
    ? JSON.stringify([
        source,
        text,
        projectIdentity(p),
        projectIdentity(dest),
        owner.id,
        owner.missionVersion,
        owner.name,
        owner.role,
        owner.cwd,
        owner.branch,
        !!owner.queuePaused,
      ])
    : undefined
  const reviewing = !!review && binding === review

  useLayoutEffect(() => {
    if (receipt) return
    if (previous.current !== identity) {
      previous.current = identity
      select(undefined)
      setReview(undefined)
      setNotice('The note changed. Select a passage again.')
    } else if (review && binding !== review) {
      setReview(undefined)
      setNotice('The selection or destination changed. Review the current details again.')
    }
    if (destination && !dest) setDestination('')
    if (to && !owner) setTo('')
    // An observed copy closes this request even if the HTTP response was lost.
    // A later dismissal lets the user deliberately send a fresh copy.
    if (prior) intent.clear()
  }, [identity, review, binding, destination, dest, to, owner, receipt, prior])
  useLayoutEffect(() => {
    if (!body.current || foreground === false) return
    body.current.scrollTop = 0
    // Keep Tab in reading order. Never focus the final send button automatically.
    const next =
      field.current ?? body.current.querySelector<HTMLElement>(reviewing || receipt ? 'pre' : 'select')
    ;(next ?? body.current).focus({ preventScroll: true })
  }, [reviewing, receipt, notice, selection])

  function capture(full: boolean) {
    const el = field.current
    if (!el || !note) return
    const start = full ? 0 : originalOffset(note.text, el.selectionStart)
    const end = full ? note.text.length : originalOffset(note.text, el.selectionEnd)
    const error = selectionError(note.text.slice(start, end))
    select(error ? undefined : { start, end })
    setNotice(error ?? '')
    if (error) el.focus({ preventScroll: true })
  }
  async function send() {
    if (!reviewing || !owner?.missionVersion || !source || !dest || busy || foreground === false) return
    const { note, at, revision, decision, start, end } = source
    const payload = {
      destination,
      to,
      expectedOwner: owner.missionVersion,
      note,
      at,
      revision,
      decision,
      start,
      end,
      text,
    }
    const ok = await run('shareNote', { ...payload, key: intent.keyFor(payload) }, (result) => {
      if (result?.project !== destination || typeof result.message !== 'string' || !result.message.trim())
        throw new Error('Missing message receipt')
      intent.clear()
      setReceipt({
        project: destination,
        message: result.message,
        source,
        text,
        to,
        label: [dest.name, owner.name, owner.id].join(' · '),
      })
    })
    if (!ok) {
      setNotice('Relay could not confirm sharing. Retry this review or check Messages before editing.')
    }
  }
  if (receipt) {
    const target = others.find((project) => project.id === receipt.project)
    const row = uniqueById(target?.messages ?? []).find((m) => m.id === receipt.message)
    const ready = row && samePassage(row, receipt.source, receipt.to, receipt.text)
    return (
      <>
        <Head title="Passage shared" icon={<CheckCircle2 size={18} />} />
        <div className="rd-body rd-share-body" tabIndex={-1} ref={body}>
          <strong>{receipt.label}</strong>
          <div className="rd-box rd-success" role="status">
            {ready
              ? pendingAssignment(row)
                ? 'Queued for the next assignment'
                : deliveryLabel(row)
              : 'Message saved. Waiting for the receipt to sync.'}
            <code>{receipt.message}</code>
          </div>
          <Passage text={receipt.text} />
          <button
            className="rd-primary"
            disabled={!ready || !openNoteLink}
            onClick={() => openNoteLink?.(receipt.project, 'message', receipt.message)}
          >
            Open message receipt <ExternalLink size={14} />
          </button>
        </div>
      </>
    )
  }
  return (
    <>
      <Head
        title={reviewing ? 'Review passage' : 'Share passage'}
        icon={<Share2 size={17} />}
        detail={p.name}
      />
      <div className="rd-form">
        <div className="rd-body rd-share-body" tabIndex={-1} ref={body} inert={busy}>
          {!note || !projects.length ? (
            <div className="rd-box rd-callout" role="alert">
              {!note ? 'This note is unavailable.' : 'Another project is required.'}
            </div>
          ) : (
            <>
              {notice && !prior && (
                <div role="alert" className="rd-box rd-callout">
                  {notice}
                </div>
              )}
              <p className="rd-muted">
                The selected text goes to the agent as an untrusted reference with their next assignment.
                Sharing won’t start or steer a turn. Later edits stay here.
              </p>
              {reviewing && dest && owner && (
                <div className="rd-box">
                  <strong>
                    <bdi>{p.name}</bdi> · {kind(note)} v{note.revision ?? 1}
                  </strong>
                  <div className="rd-inline">
                    <ArrowRight size={14} />
                    <span>
                      <bdi>{dest.name}</bdi> · <bdi>{owner.name}</bdi> · <bdi>{owner.role}</bdi>
                    </span>
                  </div>
                  <span className="rd-muted">
                    <bdi>{owner.cwd || dest.cwd}</bdi> · <bdi>{owner.id}</bdi>
                  </span>
                  {(owner.queuePaused || dest.paused) && (
                    <span className="rd-muted">Destination queue paused</span>
                  )}
                </div>
              )}
              {!selection ? (
                <div className="rd-stack rd-tight">
                  <label className="rd-field">
                    {kind(note)} v{note.revision ?? 1} · Select a passage
                    <textarea
                      aria-label="Note text"
                      ref={field}
                      key={identity}
                      readOnly
                      rows={5}
                      value={note.text}
                    />
                  </label>
                  <div className="rd-inline rd-wrap">
                    <button className="rd-btn rd-mini" onClick={() => capture(false)}>
                      Use selection
                    </button>
                    <button className="rd-link" onClick={() => capture(true)}>
                      Use full note
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rd-stack rd-tight" aria-live="polite">
                  <div className="rd-inline rd-wrap rd-space">
                    <strong>Selected passage</strong>
                    {!reviewing && (
                      <button
                        className="rd-link"
                        onClick={() => {
                          select(undefined)
                          setNotice('')
                        }}
                      >
                        Change selection
                      </button>
                    )}
                  </div>
                  <Passage text={text} />
                </div>
              )}
              {!reviewing && (
                <>
                  <label className="rd-field">
                    Destination project
                    <select
                      value={destination}
                      onChange={(e) => {
                        setDestination(e.target.value)
                        setTo('')
                      }}
                    >
                      <option value="">Choose project</option>
                      {projects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.name} · {project.cwd || project.id}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="rd-field">
                    Destination agent
                    <select
                      value={to}
                      onChange={(e) => setTo(e.target.value)}
                      disabled={!dest || !agents.length}
                    >
                      <option value="">{dest && !agents.length ? 'No active agents' : 'Choose agent'}</option>
                      <ThreadList workers={agents} showIds />
                    </select>
                  </label>
                  {owner && !owner.missionVersion && (
                    <p role="alert">Agent details unavailable. Refresh before sharing.</p>
                  )}
                </>
              )}
              {prior && dest && (
                <div className="rd-box rd-callout" role="status">
                  This agent already has a copy of this passage.
                  <button
                    className="rd-link rd-share-note"
                    disabled={!openNoteLink || dest.messages.filter((m) => m.id === prior.id).length !== 1}
                    onClick={() => openNoteLink?.(dest.id, 'message', prior.id)}
                  >
                    Open message receipt <ExternalLink size={13} />
                  </button>
                </div>
              )}
            </>
          )}
        </div>
        <div className="rd-foot">
          {reviewing && (
            <button
              className="rd-btn"
              disabled={busy}
              onClick={() => {
                setReview(undefined)
                setNotice('')
              }}
            >
              Edit
            </button>
          )}
          <span className="rd-fill" />
          {reviewing ? (
            <button key="queue" className="rd-primary" disabled={busy} onClick={send}>
              {busy ? 'Queuing…' : 'Queue for next assignment'}
            </button>
          ) : (
            <button
              key="review"
              className="rd-primary"
              disabled={!binding || busy}
              onClick={() => {
                setReview(binding)
                setNotice('')
              }}
            >
              Review passage <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>
    </>
  )
}
