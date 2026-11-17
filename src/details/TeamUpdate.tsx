import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Clock3, UsersRound } from 'lucide-react'
import { Avatar } from '../Avatar'
import { deliveryLabel } from '../messageDelivery'
import { useSavedGroups, validMembers, type Group } from '../office/mapGroupStore'
import { turnAccounts } from '../TurnSettings'
import { accountLabels } from '../work/threadAccount'
import { identifier } from '../../server/attempt-evidence.mjs'
import type { Message, Worker } from '../types'
import { useIntentKey } from '../useIntentKey'
import { usePanel } from './context'
import { Head } from './Panel'
import './teamUpdate.css'

type Recipient = Pick<Worker, 'id' | 'name' | 'role'>
type Selection = Recipient & { account: string }
type Payload = { recipients: Recipient[]; text: string }
const maxPeople = 50
const maxBytes = 16 * 1024

function unique<T extends { id: string }>(rows: T[]) {
  const result = new Map<string, T | undefined>()
  for (const row of rows)
    if (typeof row.id === 'string' && row.id.trim()) result.set(row.id, result.has(row.id) ? undefined : row)
  return result
}

function selection({ id, name, role, accountId = 'default' }: Worker): Selection {
  return { id, name, role, account: accountId }
}

function Identity({
  worker,
  detail = false,
  account,
}: {
  worker: Worker
  detail?: boolean
  account?: string
}) {
  return (
    <>
      <Avatar skin={worker.skin} size={25} />
      <span className="rd-fill" title={worker.id}>
        <strong>
          <bdi>{worker.name}</bdi>
          {detail && (
            <small dir="ltr" className="rd-team-id">
              {worker.id}
            </small>
          )}
        </strong>
        <span className="rd-muted">
          {worker.role}
          {worker.archived ? ' · Archived' : worker.queuePaused ? ' · Queue paused' : ''}
        </span>
        {account && <small>{account}</small>}
      </span>
    </>
  )
}

export function TeamUpdate({ active, back }: { active: boolean; back: () => void }) {
  const { p, open, run, busy, foreground, snapshot } = usePanel()
  const [selected, setSelected] = useState<Selection[]>([])
  const [removed, setRemoved] = useState<Selection[]>([])
  const [preview, setPreview] = useState<{ name: string; signature: string }>()
  const groupPicker = useRef<HTMLSelectElement>(null)
  const members = useRef<HTMLDivElement>(null)
  const [body, setBody] = useState('')
  const [query, setQuery] = useState('')
  const [review, setReview] = useState<Payload>()
  const [notice, setNotice] = useState('')
  const heading = useRef<HTMLDivElement>(null)
  const sending = useRef(false)
  const intent = useIntentKey()
  const roster = unique(p.workers)
  const project = !p.demo && identifier(p.id) && (!snapshot || unique(snapshot.projects).get(p.id) === p)
  const hold = !project || p.activityStale || !!p.storageHold
  const profiles = accountLabels(p, turnAccounts(snapshot))
  function account(w: Worker) {
    const info = profiles.get(w)
    if (!snapshot && !info.mismatch && (w.accountId ?? 'default') === 'default')
      return profiles.visible ? 'Codex · Default' : undefined
    return profiles.visible || (info.profile && info.problem) ? info.text : undefined
  }
  // Updates are deferred. An offline or paused Codex queue can still wait,
  // but a missing or conflicting address cannot be reviewed reliably.
  function problem(id: string) {
    const w = roster.get(id)
    if (!w) return roster.has(id) ? 'Duplicate agent ID' : 'Missing agent'
    if (w.archived) return 'Archived'
    if (w.provider === 'claude') return 'Claude text only'
    if (typeof w.name !== 'string' || !w.name.trim() || typeof w.role !== 'string' || !w.role.trim())
      return 'Missing name or role'
    const info = profiles.get(w)
    if (info.ambiguous || info.mismatch || info.profile?.accountChanged)
      return info.problem ?? 'Account changed'
    if (!info.profile && (snapshot || (w.accountId ?? 'default') !== 'default')) return 'Account unavailable'
  }
  const people = project ? p.workers.filter((w) => !problem(w.id)) : []
  const stale = selected.filter(({ id, name, role, account }) => {
    const w = roster.get(id)
    return (
      !project ||
      !w ||
      problem(id) ||
      w.name !== name ||
      w.role !== role ||
      (w.accountId ?? 'default') !== account
    )
  })
  const ids = new Set(selected.map((w) => w.id))
  const { groups } = useSavedGroups(p)
  function signature(group: Group) {
    return JSON.stringify(
      group.ids.map((id) => {
        const w = roster.get(id)
        return [id, problem(id), w && selection(w)]
      }),
    )
  }
  const group = project && preview ? groups?.find((g) => g.name === preview.name) : undefined
  const changed = preview && (!group || preview.signature !== signature(group))
  const invalid = group && !validMembers(group.ids)
  const unavailable = group?.ids.filter((id) => problem(id)).length ?? 0
  const additions = group?.ids.filter((id) => !ids.has(id)) ?? []
  const over = ids.size + additions.length > maxPeople
  const canAdd = group && !changed && !invalid && !unavailable && !over && !!additions.length && !hold
  const text = body.trim()
  const tooLong = new TextEncoder().encode(text).length > maxBytes
  const disabled =
    !active ||
    busy ||
    hold ||
    !!preview ||
    !!removed.length ||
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
    setRemoved((previous) => [...previous, ...stale])
    setReview(undefined)
    setPreview(undefined)
  }, [stale.length, busy])
  useLayoutEffect(() => {
    if (changed) {
      setPreview(undefined)
      setNotice('The group or its members changed. Choose the group again to review it.')
    }
    if (hold && !busy) setReview(undefined)
  }, [changed, hold, busy])
  useLayoutEffect(() => {
    if (active) heading.current?.focus()
  }, [active, !!review])
  useLayoutEffect(() => {
    if (active && preview) members.current?.scrollIntoView({ block: 'nearest' })
  }, [active, preview])

  function choose(worker: Worker, checked: boolean) {
    setNotice('')
    setRemoved((prev) => prev.filter((w) => w.id !== worker.id))
    setSelected((prev) => (checked ? [...prev, selection(worker)] : prev.filter((w) => w.id !== worker.id)))
  }
  function addGroup() {
    if (!active || !canAdd || busy || foreground === false || stale.length) return
    setSelected([...selected, ...additions.map((id) => selection(roster.get(id)!))])
    setRemoved(removed.filter((w) => !additions.includes(w.id)))
    setPreview(undefined)
    setNotice('')
    groupPicker.current?.focus()
  }
  async function send() {
    if (disabled || !review || !heading.current || sending.current || foreground === false) return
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
      <div className="rd-form rd-team" data-workspace-draft={text ? 'team update' : undefined}>
        <div className="rd-body" inert={busy}>
          <div ref={heading} className="rd-inline rd-team-note" tabIndex={-1}>
            <Clock3 size={16} />
            <span>
              Your update waits for each agent’s next eligible assignment. It won’t start a new turn.
            </span>
          </div>
          {notice && (
            <p role="alert" className="rd-box rd-callout">
              {notice}
            </p>
          )}
          {hold && (
            <p role="alert" className="rd-warn">
              {p.storageHold
                ? 'Retry saving pending project activity before reviewing.'
                : 'Refresh the project to verify recipients before reviewing.'}
            </p>
          )}
          {!!removed.length && (
            <div role="alert" className="rd-box rd-callout rd-stack rd-tight">
              <p>
                {removed.map((w) => w.name + ' (' + w.id + ')').join(', ')} changed or became unavailable.
                Check your selection again.
              </p>
              <button type="button" className="rd-link" onClick={() => setRemoved([])}>
                {selected.length ? 'Keep ' + selected.length + ' selected' : 'Dismiss'}
              </button>
            </div>
          )}
          {review && !stale.length ? (
            <>
              <div className="rd-stack rd-tight">
                <strong>To {selected.length} agents</strong>
                <div className="rd-choices" role="list" aria-label="Selected recipients" tabIndex={0}>
                  {review.recipients.map(({ id }) => (
                    <div role="listitem" key={id} className="rd-inline rd-team-person">
                      <Identity worker={roster.get(id)!} account={account(roster.get(id)!)} detail />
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
                {project && !!groups?.length && (
                  <select
                    aria-label="Saved Map groups"
                    ref={groupPicker}
                    value={group?.name ?? ''}
                    onChange={(event) => {
                      const next = groups.find((g) => g.name === event.target.value)
                      setPreview(next && { name: next.name, signature: signature(next) })
                    }}
                  >
                    <option value="">Choose a saved Map group…</option>
                    {groups.map((g) => (
                      <option key={g.name} value={g.name}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                )}
                {group ? (
                  <>
                    <p className="rd-muted">
                      Project-wide preview{ids.size > 0 && ' · Keeps prior selections'}
                    </p>
                    {!invalid && (
                      <div
                        ref={members}
                        className="rd-choices"
                        role="list"
                        aria-label="Group preview"
                        tabIndex={0}
                      >
                        {group.ids.map((id) => {
                          const worker = roster.get(id)
                          const issue = problem(id)
                          return (
                            <div role="listitem" key={id} className="rd-inline rd-team-person">
                              {worker ? (
                                <Identity
                                  worker={worker}
                                  detail
                                  account={issue ? undefined : account(worker)}
                                />
                              ) : (
                                <bdi className="rd-fill">{id}</bdi>
                              )}
                              {issue && !worker?.archived ? (
                                <span className="rd-warn">{issue}</span>
                              ) : (
                                ids.has(id) && <span className="rd-muted">Selected</span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                    {invalid || unavailable || over || !additions.length ? (
                      <p className="rd-warn" role="status">
                        {invalid
                          ? 'Saved group IDs are missing or duplicated.'
                          : unavailable
                            ? unavailable + ' unavailable. Choose recipients individually instead.'
                            : over
                              ? 'This would exceed 50 recipients. Choose recipients individually instead.'
                              : 'Everyone in this group is already selected.'}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <>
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
                          <Identity worker={w} detail={detail(w)} account={account(w)} />
                        </label>
                      ))}
                      {!visible.length && <p className="rd-muted">No matching agents.</p>}
                    </div>
                    {people.length < 2 && (
                      <p className="rd-warn">A team update needs at least two active Codex agents.</p>
                    )}
                  </>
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
            onClick={() => {
              if (review) setReview(undefined)
              else if (group) {
                setPreview(undefined)
                groupPicker.current?.focus()
              } else back()
            }}
          >
            <ArrowLeft size={14} />
            {review ? 'Edit update' : group ? 'Cancel preview' : 'Back to message'}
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
          ) : group ? (
            <button
              type="button"
              key="add"
              className="rd-primary"
              disabled={!canAdd || busy}
              onClick={addGroup}
            >
              {canAdd
                ? 'Add ' + additions.length + (additions.length === 1 ? ' recipient' : ' recipients')
                : 'Add group'}
            </button>
          ) : (
            <button
              type="button"
              key="review"
              className="rd-primary"
              disabled={disabled}
              onClick={() => {
                setNotice('')
                setReview({ text, recipients: selected.map(({ id, name, role }) => ({ id, name, role })) })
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
