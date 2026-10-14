import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, CheckCircle2, ExternalLink, Send } from 'lucide-react'
import { resultContext } from '../../server/result-context.mjs'
import { taskEvidence } from '../../server/evidence.mjs'
import { digest, replyDigest } from '../digest'
import { statuses } from '../model'
import { turnAccounts } from '../TurnSettings'
import { loginChange } from '../work/loginChange.mjs'
import { accountLabels } from '../work/threadAccount'
import { agentLabel, agentLabels } from '../agentLabel'
import { OwnerSettings } from '../missions/OwnerReview'
import type { Project, Worker } from '../types'
import { DestinationContext } from './DestinationContext'
import { Head } from './Panel'
import { originalOffset } from './ReplyReference'
import { usePanel } from './context'
import { eligibleResult } from './resultHandoff'
import { resultIdentity } from './resultIdentity'
import { markerInput, previousResults, useSentResult, type ResultMarker } from './useSentResult'
import './send-result.css'

type Excerpt = { identity: string; original: string; start: number; end: number }
type Address = {
  project: string
  name: string
  path: string
  worker: string
  agent: string
  account?: string
  checkout: string
}
type Review = {
  context?: string
  binding: string
  expectedOwner: string
  from: Address
  target: Address
  task: string
  version: string
  attempt: string
  excerpt: Excerpt
  title: string
  expected: string
  review: boolean
  prior: string[]
  paused: boolean
}
type ContextChoices = { limitDeferred?: string; guardGuidance?: string }
type Receipt = ResultMarker & {
  limitDeferred: boolean
  guardGuidance: boolean
  project: string
  task: string
  target: Address
}
type Request = Awaited<ReturnType<typeof prepare>>

// Keep only the reviewed operation's fingerprint and retry ID in this tab.
// Neither the result nor the assignment fields belong in browser storage.
const slot = 'relay:sendResult'
function readPending(): ResultMarker | undefined {
  try {
    const record = JSON.parse(sessionStorage.getItem(slot) || 'null')
    if (
      typeof record?.hash === 'string' &&
      /^[0-9a-f]{64}$/.test(record.hash) &&
      typeof record.intent === 'string' &&
      /^[0-9a-f-]{36}$/.test(record.intent)
    )
      return { hash: record.hash, intent: record.intent }
  } catch {
    /* In-memory retry still works. */
  }
}

function retire({ hash, intent }: ResultMarker, restore?: ResultMarker) {
  try {
    const pending = readPending()
    if (pending?.hash !== hash || pending.intent !== intent) return
    if (restore) sessionStorage.setItem(slot, JSON.stringify({ hash: restore.hash, intent: restore.intent }))
    else sessionStorage.removeItem(slot)
  } catch {
    /* The receipt is authoritative. */
  }
}

async function prepare(reviewed: Review, { limitDeferred, guardGuidance }: ContextChoices) {
  const { from, target, task, attempt, version, excerpt, title, expected, review, prior, expectedOwner } =
    reviewed
  const { start, end } = excerpt
  const source = {
    task,
    worker: from.worker,
    attempt,
    version,
    digest: await replyDigest(excerpt.original),
    start,
    end,
  }
  const expectedContext = reviewed.context ? await digest(reviewed.context) : undefined
  if ((limitDeferred || guardGuidance) && !expectedContext)
    throw new Error('Review the destination context first.')
  const destination = target.project
  const to = target.worker
  // Match the server's ordered receipt hash even if the transport key changes.
  const reviewHash = await digest(
    JSON.stringify([
      { project: from.project, ...source },
      destination,
      to,
      title,
      expected,
      review,
      prior,
      expectedOwner,
      ...(expectedContext ? [expectedContext] : []),
      ...(limitDeferred ? [true] : []),
      ...(guardGuidance ? ['guardGuidance'] : []),
    ]),
  )
  const hash = await digest(markerInput(reviewHash, destination, to, { project: from.project, ...source }))
  const pending = readPending()
  // Older tabs can still retry an identical review. Only new markers
  // can verify a saved destination without repeating the review.
  const intent =
    pending && (pending.hash === hash || pending.hash === reviewHash) ? pending.intent : crypto.randomUUID()
  return {
    reviewHash,
    hash,
    intent,
    payload: {
      intent,
      source,
      destination,
      to,
      title,
      expected,
      review,
      prior,
      expectedOwner,
      ...(expectedContext && { expectedContext }),
      ...(limitDeferred && { limitDeferred: true }),
      ...(guardGuidance && { guardGuidance: true }),
    },
  }
}

function address(project: Project, agent: Worker, cwd?: string): Address {
  return {
    project: project.id,
    name: project.name,
    path: project.cwd!,
    worker: agent.id,
    agent: agentLabel(project.workers, agent) ?? agent.name,
    checkout: cwd || agent.cwd || project.cwd!,
  }
}
function Endpoint({ label, value }: { label: string; value: Address }) {
  return (
    <div className="rd-send-endpoint">
      <span className="rd-muted">{label}</span>
      <strong>
        <bdi>{value.name}</bdi> · <bdi>{value.agent}</bdi>
      </strong>
      {value.account && <bdi>{value.account}</bdi>}
      <code>{value.path}</code>
      {value.checkout !== value.path && <code>Worktree · {value.checkout}</code>}
    </div>
  )
}

function Passage({ value }: { value: Excerpt }) {
  return (
    <div className="rd-stack rd-tight">
      <div className="rd-inline rd-space rd-wrap">
        <strong>Selected excerpt</strong>
        <span className="rd-muted">
          UTF-16 [{value.start}, {value.end})
        </span>
      </div>
      <pre className="rd-send-selection" tabIndex={0} dir="auto">
        {value.original.slice(value.start, value.end)}
      </pre>
    </div>
  )
}

export function SendResult() {
  const { p, panel, snapshot, act, close, foreground, openProjectTask } = usePanel()
  const projects = snapshot?.projects ?? []
  const t = p.tasks.find((item) => item.id === panel.id)
  const attempt = eligibleResult(p, t)
  const author = p.workers.find((w) => w.id === t?.worker)
  const unique = (id: string) => projects.filter((item) => item.id === id).length === 1
  const uniqueBinding = (w: Worker) =>
    !w.codex ||
    projects.reduce((n, item) => n + item.workers.filter((agent) => agent.codex === w.codex).length, 0) === 1
  const source =
    t && attempt?.turn && author && p.cwd && !p.demo && unique(p.id) && uniqueBinding(author)
      ? address(p, author, attempt.cwd)
      : undefined
  const original = t?.result ?? ''
  const identity = JSON.stringify([
    source?.project,
    source?.worker,
    source?.path,
    source?.checkout,
    author?.codex,
    author?.accountId,
    author?.provider,
    author?.cwd,
    attempt?.accountId,
    attempt?.provider,
    t?.id,
    t?.title,
    t?.assignmentVersion,
    attempt?.id,
    attempt?.turn,
  ])
  const sourcePaths = [p.cwd, author?.cwd, attempt?.cwd]
  const choices = projects.filter(
    (item) =>
      item.id !== p.id && !item.demo && item.cwd && !sourcePaths.includes(item.cwd) && unique(item.id),
  )
  const [destination, setDestination] = useState('')
  const [to, setTo] = useState('')
  const target = choices.find((item) => item.id === destination)
  const agents =
    target?.workers.filter(
      (w) =>
        !w.archived &&
        (!w.cwd || !sourcePaths.includes(w.cwd)) &&
        uniqueBinding(w) &&
        target.workers.filter((agent) => agent.id === w.id).length === 1,
    ) ?? []
  const names = agentLabels(target?.workers ?? [])
  const accounts = accountLabels(target ?? p, turnAccounts(snapshot))
  const destinations = agents.map((worker) => {
    const { profile, provider, mismatch, label, name } = accounts.get(worker)
    const account = accounts.visible && name ? label + ' · ' + name : undefined
    const blocked =
      provider === 'claude'
        ? 'Claude supports independent text assignments only'
        : mismatch
          ? 'Thread and account do not match'
          : !profile
            ? 'Account unavailable'
            : profile.accountChanged
              ? loginChange.label
              : undefined
    return { worker, profile, blocked, account }
  })
  const selected = destinations.find(({ worker }) => worker.id === to)
  const agent = selected?.blocked ? undefined : selected?.worker
  const ownerVersion = agent?.missionVersion
  const expectedOwner = ownerVersion && /^[0-9a-f]{64}$/.test(ownerVersion) ? ownerVersion : undefined
  // Capture the reviewed display name for the receipt only. The submitted
  // address continues to use the worker ID and the recipient version.
  const recipient = target && agent ? { ...address(target, agent), account: selected?.account } : undefined
  const { prior, previous, ambiguous } = previousResults(p, t, target, agent?.id)
  const hold =
    p.activityStale || target?.activityStale
      ? 'Reconnect to Relay before assigning.'
      : p.storageHold || target?.storageHold
        ? 'Save pending activity before assigning.'
        : undefined

  const field = useRef<HTMLTextAreaElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const [excerpt, select] = useState<Excerpt>()
  const [goal, setGoal] = useState('')
  const [expected, setExpected] = useState('')
  const [review, setReview] = useState(true)
  const [confirmation, confirm] = useState<Review>()
  // Each opt-in stays tied to its own reviewed context through Edit and drift.
  const [options, setOptions] = useState<ContextChoices>({})
  const limit = choice('limitDeferred')
  const guidance = choice('guardGuidance')
  const pending = limit.pending || guidance.pending
  const [request, setRequest] = useState<Request>()
  const [marker, setMarker] = useState(readPending)
  const [receipt, setReceipt] = useState<Receipt>()
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [uncertain, setUncertain] = useState(false)
  const [rejectedPrior, rejectPrior] = useState<string>()
  const [rejectedOwner, rejectOwner] = useState<string>()
  const [rejectedContext, rejectContext] = useState<{ project: string; worker: string; context: string }>()
  const lock = useRef(false)
  const live = useRef(true)
  const staleSource = excerpt && (!source || excerpt.original !== original || excerpt.identity !== identity)
  const saved = useSentResult(projects, p, source ? t : undefined, receipt ?? marker)
  const match = saved && saved !== 'checking' ? saved : undefined
  const binding = JSON.stringify([
    source?.name,
    source?.agent,
    recipient,
    agent?.codex,
    expectedOwner,
    !!target?.paused,
    prior,
    previous.map((item) => [item.id, item.status, item.title]),
  ])
  const changed = staleSource || (confirmation && confirmation.binding !== binding)
  const reviewing = !!confirmation
  const context = target && agent && (reviewing || rejectedContext) ? resultContext(target, agent) : null
  const serialized = context ? JSON.stringify(context) : undefined
  const contextRejected =
    rejectedContext?.project === destination &&
    rejectedContext.worker === to &&
    (!serialized || rejectedContext.context === serialized)
  const contextChanged = confirmation?.context !== undefined && confirmation.context !== serialized
  const priorKey = JSON.stringify([attempt?.id, destination, to, prior])
  const complete = !!(
    rejectedPrior !== priorKey &&
    !hold &&
    !contextRejected &&
    source &&
    !staleSource &&
    excerpt &&
    recipient &&
    expectedOwner &&
    expectedOwner !== rejectedOwner &&
    goal.trim() &&
    expected.trim() &&
    goal.length <= 500 &&
    expected.length <= 2000 &&
    !ambiguous
  )

  useLayoutEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  useLayoutEffect(() => {
    if (foreground === false) return
    body.current?.scrollTo(0, 0)
    if (reviewing || receipt || error) body.current?.focus()
  }, [reviewing, receipt, foreground, error])

  function back(message = '') {
    confirm(undefined)
    setRequest(undefined)
    setUncertain(false)
    setError(message)
  }
  function finish(sent: Review, packet: Request, id: string) {
    lock.current = false
    // A late refresh can finish after Escape. Keep the marker until the
    // receipt can be shown, so reopening Send can still find the assignment.
    if (!live.current) return
    retire(packet)
    setReceipt({
      project: sent.target.project,
      task: id,
      target: sent.target,
      hash: packet.hash,
      intent: packet.payload.intent,
      limitDeferred: !!packet.payload.limitDeferred,
      guardGuidance: !!packet.payload.guardGuidance,
    })
    back()
    setOptions({})
    select(undefined)
    setGoal('')
    setExpected('')
    setDestination('')
    setTo('')
  }

  // Recheck on every live snapshot. A different source result can retain the
  // same assignment version. A receipt may arrive over SSE before HTTP settles.
  useLayoutEffect(() => {
    if (receipt) return
    if (rejectedContext && !contextRejected) rejectContext(undefined)
    if (rejectedOwner && expectedOwner !== rejectedOwner) rejectOwner(undefined)
    if ((uncertain || sending) && confirmation && request) {
      if (saved === 'checking') return
      const { payload } = request
      if (
        match &&
        match.project.id === payload.destination &&
        match.task.worker === payload.to &&
        match.task.handoff?.intent === payload.intent &&
        match.task.handoff.hash === request.reviewHash &&
        match.task.handoff.source.start === payload.source.start &&
        match.task.handoff.source.end === payload.source.end &&
        payload.prior.every((id) => id !== match.task.id && match.ids.has(id))
      )
        return finish(confirmation, request, match.task.id)
    }
    if (sending || hold) return
    // A lost response can still be recovered by replaying the exact submitted request.
    if (contextChanged && !uncertain && !changed)
      return back('Destination context changed. Review the assignment again.')
    if (changed || (destination && !target) || (to && !agent)) {
      // A changed roster or login hold doesn't settle an uncertain POST.
      // Only a matching receipt or definitive rejection retires its marker.
      if (staleSource) select(undefined)
      if (!target) setDestination('')
      if (!agent) {
        setTo('')
        setOptions({})
      }
      back(
        staleSource
          ? 'The source result changed. Select an excerpt again.'
          : confirmation &&
              (confirmation.from.agent !== source?.agent || confirmation.from.name !== source?.name)
            ? 'Source name changed. Review the assignment again.'
            : selected?.blocked
              ? selected.blocked + '. Review the destination account before assigning.'
              : confirmation && agent && confirmation.expectedOwner !== expectedOwner
                ? 'Destination agent settings changed. Review the assignment again.'
                : 'The destination or its prior assignments changed. Review the assignment again.',
      )
    }
  })

  useLayoutEffect(() => {
    if (!confirmation || pending) return
    let active = true
    prepare(confirmation, options).then(
      (packet) => {
        if (active) setRequest(packet)
      },
      () => {
        if (active) back('Could not verify this result. Use localhost or HTTPS and try again.')
      },
    )
    return () => {
      active = false
    }
  }, [confirmation, options, pending])

  function capture(full: boolean) {
    const el = field.current
    if (!source || !el) return
    const start = full ? 0 : originalOffset(original, el.selectionStart)
    const end = full ? original.length : originalOffset(original, el.selectionEnd)
    const text = original.slice(start, end)
    try {
      if (!text.trim() || /[\ud800-\udfff]/u.test(text))
        throw new Error('Select nonblank text with complete characters.')
      taskEvidence({ kind: 'result', text, edited: false })
      select({ original, identity, start, end })
      setError('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Choose a shorter excerpt.')
      el.focus()
    }
  }

  function showReview() {
    if (!complete || !source || !recipient || !expectedOwner || !t?.assignmentVersion || !attempt || !excerpt)
      return
    setError('')
    confirm({
      from: source,
      target: recipient,
      expectedOwner,
      task: t.id,
      attempt: attempt.id,
      version: t.assignmentVersion,
      binding,
      excerpt,
      title: goal.trim(),
      expected: expected.trim(),
      review,
      prior,
      paused: !!target?.paused,
    })
  }

  function inspectContext() {
    if (!confirmation || confirmation.context || lock.current || uncertain) return
    if (!serialized) return back('Destination context is unavailable. Refresh Relay and review again.')
    // Invalidate the unbound packet synchronously, before the digest is ready.
    setRequest(undefined)
    confirm({ ...confirmation, context: serialized })
  }

  function choice(key: keyof ContextChoices) {
    return {
      checked: !!options[key],
      pending: !!options[key] && options[key] !== confirmation?.context,
      onChange(checked: boolean) {
        if (!confirmation?.context || lock.current || uncertain || contextChanged) return
        setRequest(undefined)
        const value = checked ? confirmation.context : undefined
        setOptions((current) => ({ ...current, [key]: value }))
      },
    }
  }

  const canAssign =
    complete && !pending && !sending && !changed && (!contextChanged || uncertain) && foreground !== false
  async function assign() {
    if (lock.current || !confirmation || !request || !canAssign) return
    const displaced = readPending() ?? marker
    lock.current = true
    setSending(true)
    setError('')
    try {
      const { hash, payload } = request
      setMarker({ hash, intent: payload.intent })
      try {
        sessionStorage.setItem(slot, JSON.stringify({ hash, intent: payload.intent }))
      } catch {
        /* Keep the same request in memory. */
      }
      const result = await act('sendResult', payload)
      if (!lock.current) return
      if (result?.project !== payload.destination || typeof result.task !== 'string' || !result.task.trim())
        throw new Error('The assignment receipt was incomplete.')
      finish(confirmation, request, result.task)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Could not confirm the assignment.'
      const rejected = (e as { rejected?: boolean } | null)?.rejected
      if (lock.current && rejected && message.startsWith('Prior assignments changed.')) {
        // A stale review with different fields has a new intent. Its
        // definitive rejection must not replace a still-unseen receipt.
        const restore = displaced?.intent !== request.intent ? displaced : undefined
        retire(request, restore)
        if (!live.current) return
        setMarker(restore)
        rejectPrior(priorKey)
        back(message)
      } else if (live.current && lock.current) {
        if (message.startsWith('Destination context changed') && confirmation.context) {
          retire(request)
          setMarker(undefined)
          // A replay can have a newer snapshot than the rejected operation.
          rejectContext({
            project: confirmation.target.project,
            worker: confirmation.target.worker,
            context: confirmation.context,
          })
          back(message)
        } else if (message.startsWith('Destination account check failed.')) {
          // A temporary sign-in hold requires a fresh selection. Keep the
          // intent in case the same review is submitted after reconnect.
          setTo('')
          setOptions({})
          back(message)
        } else if (message.startsWith('Destination agent settings changed.')) {
          // A stale review was definitively rejected, even if SSE is late.
          retire(request)
          setMarker(undefined)
          rejectOwner(confirmation.expectedOwner)
          back(message)
        } else {
          setUncertain(true)
          setError(message)
        }
      }
    } finally {
      lock.current = false
      if (live.current) setSending(false)
    }
  }
  if (receipt) {
    // The POST can succeed before the stream catches up, or while the
    // immediate refresh is unavailable. Keep the receipt visible either way.
    const ready =
      match &&
      match.project.id === receipt.project &&
      match.task.id === receipt.task &&
      match.task.worker === receipt.target.worker
    return (
      <>
        <Head title="Task assigned" icon={<CheckCircle2 size={18} />} />
        <div className="rd-send-result rd-body" tabIndex={-1} ref={body}>
          <Endpoint label="Assigned to" value={receipt.target} />
          <div className="rd-box rd-success" role="status">
            <strong>Assignment saved</strong>
            {receipt.guardGuidance && <span>Guidance check requested before the first submission only.</span>}
            {receipt.limitDeferred && (
              <span>
                Message limit requested for the first attempt only. Check the assigned task for delivery
                details.
              </span>
            )}
            <code>Project · {receipt.project}</code>
            <code>Task · {receipt.task}</code>
            {!ready && (
              <span>
                Waiting for task details. If the connection stays offline, reload to see the saved task.
              </span>
            )}
          </div>
          {openProjectTask && (
            <button
              className="rd-primary"
              disabled={!ready}
              onClick={() => openProjectTask(receipt.project, receipt.task)}
            >
              Open assigned task <ExternalLink size={14} />
            </button>
          )}
        </div>
      </>
    )
  }
  const repeat = !!confirmation?.prior.length
  const recovered =
    !confirmation &&
    match &&
    (!destination || match.project.id === destination) &&
    (!to || match.task.worker === to)
      ? resultIdentity(match.project, turnAccounts(snapshot))(match.task, false)
      : undefined
  return (
    <>
      <Head
        title={confirmation ? 'Review assignment' : 'Assign to another project'}
        icon={<Send size={17} />}
        detail={t?.title}
      />
      <div className="rd-form rd-send-result">
        <div className="rd-body" ref={body} tabIndex={-1}>
          {hold && (
            <p role="status" className="rd-warn">
              {hold}
            </p>
          )}
          {recovered && marker && match && openProjectTask && (
            <section className="rd-box rd-success" aria-label="Saved assignment">
              <strong>Previous assignment saved</strong>
              <span>
                Current destination · <bdi>{match.project.name}</bdi> · <bdi>{recovered.owner}</bdi>
              </span>
              {recovered.profile && <bdi>{recovered.profile}</bdi>}
              {recovered.profileWarning && <span className="rd-warn">{recovered.profileWarning}</span>}
              <code>
                Task · <bdi>{match.task.id}</bdi>
              </code>
              <code>
                Current checkout · <bdi>{recovered.agent?.cwd || match.project.cwd}</bdi>
              </code>
              <button
                type="button"
                className="rd-btn"
                onClick={() => {
                  retire(marker)
                  openProjectTask(match.project.id, match.task.id)
                }}
              >
                Open assigned task <ExternalLink size={14} />
              </button>
            </section>
          )}
          {error && (
            <div className="rd-box rd-callout" role="alert">
              {error}
            </div>
          )}
          {confirmation ? (
            <>
              <div className="rd-send-route rd-box">
                <Endpoint label="From" value={confirmation.from} />
                <Endpoint label="To" value={confirmation.target} />
              </div>
              <div className="rd-stack rd-tight">
                <strong>Goal</strong>
                <span className="rd-copy">{confirmation.title}</span>
              </div>
              <div className="rd-stack rd-tight">
                <strong>Expected result</strong>
                <span className="rd-copy">{confirmation.expected}</span>
              </div>
              {target && agent && !changed && (
                <section className="rd-box rd-outline rd-copy" aria-label="Destination agent settings">
                  <strong>Destination agent settings</strong>
                  <OwnerSettings p={target} worker={agent} snapshot={snapshot} />
                  <p className="rd-muted">Queued tasks use the settings in effect when they start.</p>
                </section>
              )}
              {!sending && !uncertain && !changed && !contextChanged && (
                <DestinationContext
                  context={context}
                  inspected={!!confirmation.context}
                  onInspect={inspectContext}
                  limit={limit}
                  guidance={guidance}
                />
              )}
              {guidance.checked && (
                <p role="status" className={guidance.pending ? 'rd-warn' : 'rd-muted'}>
                  {guidance.pending
                    ? context
                      ? 'Guidance check pending. Review Destination context before assigning.'
                      : 'Guidance check pending. Refresh Relay to review the destination context.'
                    : 'This task will pause if destination guidance changes before first submission.'}
                </p>
              )}
              {limit.checked && (
                <p role="status" className={limit.pending ? 'rd-warn' : 'rd-muted'}>
                  {limit.pending
                    ? context
                      ? 'Message limit pending. Review Destination context before assigning.'
                      : 'Message limit pending. Refresh Relay to review the destination context.'
                    : 'Message limit selected for the first attempt only.'}
                </p>
              )}
              {uncertain && <p className="rd-muted">Retry uses the original assignment and review.</p>}
              <Passage value={confirmation.excerpt} />
              <p className="rd-muted">
                The destination thread receives this excerpt as an untrusted reference alongside your goal and
                expected result. Relay records the source IDs locally. No files or conversation history are
                copied.
              </p>
              <div className="rd-stack rd-tight">
                <strong>
                  {confirmation.review
                    ? 'Review required before completion'
                    : 'No completion review required'}
                </strong>
                <p className="rd-muted">
                  {confirmation.paused
                    ? 'The destination is paused.'
                    : agent?.queuePaused
                      ? 'The agent’s queue is paused.'
                      : !selected?.profile?.online
                        ? 'The destination account is offline. This task will queue.'
                        : !selected.profile.signedIn
                          ? 'This task will queue until the destination account signs in.'
                          : 'The task may start immediately.'}{' '}
                  Destination permissions and queue limits apply.
                </p>
              </div>
              {repeat && !changed && !ambiguous && (
                <div role="alert" className="rd-box rd-callout">
                  <strong>Previously assigned to this agent</strong>
                  <span>Assign again creates a separate task.</span>
                  {previous.map((item) => (
                    <div className="rd-send-endpoint" key={item.id}>
                      <span>
                        <strong>
                          <bdi>{item.title}</bdi>
                        </strong>{' '}
                        · {statuses[item.status]}
                      </span>
                      <code>{item.id}</code>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              {source ? (
                <>
                  <Endpoint label="From" value={source} />
                  {excerpt && !staleSource ? (
                    <div className="rd-stack rd-tight">
                      <Passage value={excerpt} />
                      <button className="rd-link" autoFocus onClick={() => select(undefined)}>
                        Change excerpt
                      </button>
                    </div>
                  ) : (
                    <div className="rd-stack rd-tight">
                      <label className="rd-field">
                        Source result
                        <textarea
                          readOnly
                          autoFocus
                          spellCheck={false}
                          ref={field}
                          rows={5}
                          value={original.replace(/\r\n?/g, '\n')}
                        />
                      </label>
                      <div className="rd-inline rd-wrap">
                        <button
                          className="rd-btn rd-mini"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => capture(false)}
                        >
                          Use selection
                        </button>
                        <button className="rd-link" onClick={() => capture(true)}>
                          Use full result
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div role="alert" className="rd-box rd-callout">
                  This result is unavailable or has no unique completed attempt.
                </div>
              )}
              <label className="rd-field">
                Destination project
                <select
                  required
                  value={target?.id ?? ''}
                  onChange={(e) => {
                    setOptions({})
                    setDestination(e.target.value)
                    setTo('')
                    setError('')
                  }}
                >
                  <option value="">Choose a project</option>
                  {choices.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} · {item.cwd}
                    </option>
                  ))}
                </select>
              </label>
              {!choices.length && (
                <p className="rd-muted">Open a different local checkout to assign an excerpt.</p>
              )}
              <label className="rd-field">
                Destination agent
                <select
                  required
                  value={agent?.id ?? ''}
                  disabled={!target}
                  onChange={(e) => {
                    setOptions({})
                    setTo(e.target.value)
                    setError('')
                  }}
                >
                  <option value="">Choose an agent</option>
                  {destinations.map(({ worker: w, blocked, account }) => (
                    <option key={w.id} value={w.id} disabled={!!blocked}>
                      {names.get(w.id) ?? w.name}
                      {account && ' · ' + account}
                      {blocked && ' · ' + blocked}
                      {w.queuePaused && ' · Queue paused'}
                      {' · ' + (w.cwd || target?.cwd)}
                    </option>
                  ))}
                </select>
              </label>
              {agent && !expectedOwner && (
                <p role="alert" className="rd-muted">
                  Destination settings are unavailable. Refresh Relay before assigning this task.
                </p>
              )}
              {agent?.queuePaused && (
                <p role="status" className="rd-muted">
                  This task will wait until {recipient?.agent}’s queue resumes.
                </p>
              )}
              {target && !destinations.some(({ blocked }) => !blocked) && (
                <p className="rd-muted">
                  {destinations.length
                    ? 'Choose a project with an available Codex agent.'
                    : 'No available agents in a separate checkout.'}
                </p>
              )}
              {ambiguous ? (
                <p role="alert" className="rd-muted">
                  Prior assignments have conflicting IDs. Review the destination project.
                </p>
              ) : (
                prior.length > 0 && (
                  <p className="rd-muted" role="status">
                    This agent already has {prior.length} {prior.length === 1 ? 'assignment' : 'assignments'}{' '}
                    from this result. Review before assigning again.
                  </p>
                )
              )}
              <label className="rd-field">
                Goal
                <textarea
                  required
                  maxLength={500}
                  rows={2}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="What should this agent do?"
                />
              </label>
              <label className="rd-field">
                Expected result
                <textarea
                  required
                  maxLength={2000}
                  rows={2}
                  value={expected}
                  onChange={(e) => setExpected(e.target.value)}
                  placeholder="How will you know the task is complete?"
                />
              </label>
              <label className="rd-check">
                <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
                Ask me to review the result before completion
              </label>
            </>
          )}
        </div>
        <div className="rd-foot">
          {confirmation ? (
            <>
              <button className="rd-btn" disabled={sending} onClick={() => back()}>
                Edit
              </button>
              <span className="rd-fill" />
              <button className="rd-primary" disabled={!request || !canAssign} onClick={assign}>
                {sending
                  ? 'Assigning…'
                  : uncertain
                    ? 'Retry assignment'
                    : repeat
                      ? 'Assign again'
                      : 'Assign task'}{' '}
                <Send size={14} />
              </button>
            </>
          ) : (
            <>
              <button className="rd-btn" onClick={close}>
                Cancel
              </button>
              <span className="rd-fill" />
              <button className="rd-primary" disabled={!complete} onClick={showReview}>
                Review assignment <ArrowRight size={14} />
              </button>
            </>
          )}
        </div>
      </div>
    </>
  )
}
