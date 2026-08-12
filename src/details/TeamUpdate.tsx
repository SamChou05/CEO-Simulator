import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Clock3, UsersRound } from 'lucide-react'
import { Avatar } from '../Avatar'
import { deliveryLabel } from '../messageDelivery'
import type { Message, Worker } from '../types'
import { useIntentKey } from '../useIntentKey'
import { usePanel } from './context'
import { Head } from './Panel'
import './teamUpdate.css'

type Recipient = Pick<Worker, 'id' | 'name' | 'role'>
type Payload = { recipients: Recipient[]; text: string }
const maxPeople = 50
const maxBytes = 16 * 1024

function unique<T extends { id: string }>(rows: T[]) {
  const result = new Map<string, T | undefined>()
  for (const row of rows)
    if (typeof row.id === 'string' && row.id.trim()) result.set(row.id, result.has(row.id) ? undefined : row)
  return result
}

function Identity({ worker, detail = false }: { worker: Worker; detail?: boolean }) {
  return (
    <>
      <Avatar skin={worker.skin} size={25} />
      <span className="rd-fill" title={worker.id}>
        <strong>{worker.name}</strong>
        <span className="rd-muted">
          {worker.role}
          {worker.archived ? ' · Archived' : worker.queuePaused ? ' · Queue paused' : ''}
        </span>
        {detail && <small>{worker.id}</small>}
      </span>
    </>
  )
}

export function TeamUpdate({ active, back }: { active: boolean; back: () => void }) {
  const { p, open, run, busy, foreground } = usePanel()
  const [selected, setSelected] = useState<Recipient[]>([])
  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [review, setReview] = useState<Payload>()
  const [notice, setNotice] = useState('')
  const heading = useRef<HTMLDivElement>(null)
  const sending = useRef(false)
  const intent = useIntentKey()
  const roster = unique(p.workers)
  const people = p.workers.filter(
    (w) =>
      roster.get(w.id) === w &&
      !w.archived &&
      !p.demo &&
      typeof w.name === 'string' &&
      w.name.trim() &&
      typeof w.role === 'string' &&
      w.role.trim(),
  )
  const stale = selected.filter(({ id, name, role }) => {
    const w = roster.get(id)
    return !w || w.archived || w.name !== name || w.role !== role || p.demo
  })
  const ids = new Set(selected.map((w) => w.id))
  const text = body.trim()
  const tooLong = new TextEncoder().encode(text).length > maxBytes
  const disabled =
    !active ||
    busy ||
    stale.length > 0 ||
    !text ||
    tooLong ||
    selected.length < 2 ||
    selected.length > maxPeople

  // Drop the old authority permanently. A name reverting on a later snapshot
  // must not restore a previous choice or confirmation.
  useLayoutEffect(() => {
    if (!stale.length || busy) return
    setSelected(selected.filter((w) => !stale.includes(w)))
    setReview(undefined)
    setQuery('')
    setNotice(
      stale.map((w) => w.name).join(', ') + ' changed or became unavailable. Check your selection again.',
    )
  }, [stale.length, busy])
  useLayoutEffect(() => {
    if (active) heading.current?.focus()
  }, [active, !!review])

  function choose({ id, name, role }: Worker, checked: boolean) {
    setNotice('')
    setSelected((prev) => (checked ? [...prev, { id, name, role }] : prev.filter((w) => w.id !== id)))
  }
  async function send() {
    if (disabled || !review || sending.current || foreground === false) return
    sending.current = true
    const saved = await run('sendUpdate', { ...review, key: intent.keyFor(review) }, (id) => {
      if (typeof id !== 'string' || !id.trim()) throw new Error('Missing update receipt')
      intent.clear()
      open({ kind: 'message', id })
    })
    sending.current = false
    if (!saved) {
      setNotice(
        'Relay could not confirm the update. Retry the same draft or check Messages before changing it.',
      )
      setReview(undefined)
    }
  }
  const term = query.trim().toLowerCase()
  const visible = people.filter((w) => [w.name, w.role, w.id].some((s) => s.toLowerCase().includes(term)))
  const names = new Map<string, number>()
  for (const w of people) names.set(w.name, (names.get(w.name) ?? 0) + 1)
  const detail = (w: Worker) => names.get(w.name)! > 1 || (!!term && w.id.toLowerCase().includes(term))
  return (
    <>
      <Head
        icon={<UsersRound size={18} />}
        title={review ? 'Review team update' : 'Team update'}
        detail={p.name}
      />
      <div className="rd-form rd-team">
        <div className="rd-body" inert={busy}>
          <div ref={heading} className="rd-inline rd-team-note" tabIndex={-1}>
            <Clock3 size={16} />
            <span>
              Your update goes to each agent when a task starts or resumes. It won’t start a new turn.
            </span>
          </div>
          {notice && (
            <p role="alert" className="rd-box rd-callout">
              {notice}
            </p>
          )}
          {review && !stale.length ? (
            <>
              <div className="rd-stack rd-tight">
                <strong>To {selected.length} agents</strong>
                <div className="rd-choices" role="list" aria-label="Selected recipients" tabIndex={0}>
                  {review.recipients.map(({ id }) => (
                    <div role="listitem" key={id} className="rd-inline rd-team-person">
                      <Identity worker={roster.get(id)!} detail />
                    </div>
                  ))}
                </div>
              </div>
              <div className="rd-stack rd-tight">
                <strong>Update</strong>
                <div className="rd-box rd-copy">{review.text}</div>
              </div>
            </>
          ) : (
            <>
              <div className="rd-stack rd-tight">
                <div className="rd-inline rd-space">
                  <strong>Recipients</strong>
                  <span className="rd-muted" role="status">
                    {ids.size} selected · Choose 2–50
                  </span>
                </div>
                {(people.length >= 6 || !!query) && (
                  <input
                    type="search"
                    aria-label="Find recipients"
                    placeholder="Search name, role or ID"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                )}
                <div className="rd-choices" role="group" aria-label="Recipients">
                  {visible.map((w) => (
                    <label className="rd-check" key={w.id}>
                      <input
                        type="checkbox"
                        checked={ids.has(w.id)}
                        disabled={!ids.has(w.id) && ids.size >= maxPeople}
                        onChange={(e) => choose(w, e.target.checked)}
                      />
                      <Identity worker={w} detail={detail(w)} />
                    </label>
                  ))}
                  {!visible.length && <p className="rd-muted">No matching agents.</p>}
                </div>
                {people.length < 2 && (
                  <p className="rd-warn">A team update needs at least two active agents.</p>
                )}
              </div>
              <label className="rd-field">
                Update
                <textarea
                  rows={4}
                  required
                  value={body}
                  onChange={(e) => {
                    setNotice('')
                    setBody(e.target.value)
                  }}
                  placeholder="Share a finding or decision with the selected agents…"
                />
              </label>
              {tooLong && (
                <p role="alert" className="rd-warn">
                  Shorten this update to 16 KiB or less.
                </p>
              )}
            </>
          )}
        </div>
        <div className="rd-foot">
          <button
            type="button"
            className="rd-btn"
            disabled={busy}
            onClick={() => (review ? setReview(undefined) : back())}
          >
            <ArrowLeft size={14} />
            {review ? 'Edit update' : 'Back to message'}
          </button>
          <span className="rd-fill" />
          {review ? (
            <button
              type="button"
              key="send"
              className="rd-primary"
              disabled={disabled}
              onClick={(e) => {
                if (e.detail <= 1) void send()
              }}
            >
              {busy ? 'Queueing…' : 'Queue update'}
            </button>
          ) : (
            <button
              type="button"
              key="review"
              className="rd-primary"
              disabled={disabled}
              onClick={() => {
                setNotice('')
                setReview({ text, recipients: selected })
              }}
            >
              Review update
            </button>
          )}
        </div>
      </div>
    </>
  )
}

export function TeamReceipts({ current }: { current: Message }) {
  const { p, open } = usePanel()
  const messages = unique(p.messages)
  const people = unique(p.workers)
  const group = p.messages.filter((m) => m.updateId === current.updateId)
  const targets = new Set<string>()
  const valid =
    typeof current.updateId === 'string' &&
    current.updateId.trim() &&
    group.length >= 2 &&
    group.length <= maxPeople &&
    group.every((m) => {
      if (
        !m.to ||
        targets.has(m.to) ||
        messages.get(m.id) !== m ||
        !m.createdByUser ||
        m.kind !== 'message' ||
        !m.defer ||
        m.from ||
        m.replyTo ||
        m.task ||
        m.files ||
        m.remaining ||
        m.text !== current.text
      )
        return false
      targets.add(m.to)
      return true
    })
  if (!valid) return <span className="rd-muted">Team receipts unavailable or ambiguous.</span>
  return (
    <section className="rd-stack rd-tight rd-team" aria-label="Team update receipts">
      <strong>Team update · {group.length} recipients</strong>
      <div className="rd-choices">
        {group.map((m) => {
          const worker = people.get(m.to)
          const content = (
            <>
              {worker ? (
                <Identity
                  worker={worker}
                  detail={p.workers.some((w) => w.id !== worker.id && w.name === worker.name)}
                />
              ) : (
                <span className="rd-fill">Unavailable recipient</span>
              )}
              <span className="rd-muted">{deliveryLabel(m)}</span>
            </>
          )
          return m === current || !worker ? (
            <div key={m.id} aria-current={m === current || undefined} className="rd-team-person rd-inline">
              {content}
            </div>
          ) : (
            <button
              className="rd-team-person"
              type="button"
              key={m.id}
              onClick={() => open({ kind: 'message', id: m.id })}
            >
              {content}
              <ChevronRight size={14} />
            </button>
          )
        })}
      </div>
    </section>
  )
}
