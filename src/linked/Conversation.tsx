import { reviewTrace } from '../memory/reviewTrace'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, SendHorizontal } from 'lucide-react'
import { deskRequest } from '../desks/data'
import { useQuestionDraft } from './questionDraft'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import type { Account } from '../types'
import type { Change, Citation, Item, Project, Proposal, View } from './model'
import {
  currentProposal,
  fieldLabels,
  promptLimit,
  readProposal,
  sameViews,
  scopedItems,
  scopeLimit,
  validPrompt,
} from './request'
import { quoteContext } from './quoteContext'
import FieldComparison from './FieldComparison'
import { recordLabels } from './recordLabels'
import './conversation.css'

type Props = {
  project: Project
  dirtyIds: string[]
  accounts?: Account[]
  latest: () => Promise<Project>
  reveal: (id: string, citation: Citation) => void
  approve: (base: Project, changes: Change[], views?: View[]) => Promise<void>
}

type Review = {
  traceId?: string
  question: string
  base: Project
  items: ReturnType<typeof scopedItems>
  proposal: Proposal
  applied?: { changes: Change[]; views: boolean }
}

const kindNames = { plan: 'Plan', task: 'Task', update: 'Update' }
const layoutNames = { list: 'List', timeline: 'Timeline', board: 'Board' }
const fieldKeys = Object.keys(fieldLabels) as (keyof typeof fieldLabels)[]

function receipt(base: Project, project: Project, applied: NonNullable<Review['applied']>) {
  // A later revision can be an undo, an unrelated save, or several missed updates.
  // Check only the fields and views actually approved before reporting a reversal.
  if (project.revision === base.revision + 1) return 'Selected changes applied.'
  const restored = applied.changes.every(({ id, patch }) => {
    const before = base.items.find((item) => item.id === id)
    const now = project.items.find((item) => item.id === id)
    return before && now && fieldKeys.every((key) => !(key in patch) || now[key] === before[key])
  })
  return restored && (!applied.views || sameViews(base.views, project.views))
    ? 'Selected changes reverted.'
    : 'The workspace has changed since you applied these suggestions. Check the latest records and views.'
}

function toggle(ids: ReadonlySet<string>, id: string, include: boolean) {
  const next = new Set(ids)
  if (include) next.add(id)
  else next.delete(id)
  return next
}

function dateShift(before: string, after: string) {
  if (!before || !after || before === after) return ''
  const days = (Date.parse(after) - Date.parse(before)) / 86_400_000
  return (
    ' · ' + Math.abs(days) + (Math.abs(days) === 1 ? ' day' : ' days') + (days > 0 ? ' later' : ' earlier')
  )
}

function FieldChanges({ item, change }: { item: Item; change: Change }) {
  return (
    <dl className="linked-field-changes">
      {fieldKeys.map((field) => {
        const after = change.patch[field]
        if (after === undefined) return null
        return (
          <div key={field}>
            <dt>
              {fieldLabels[field]}
              {field === 'date' && dateShift(item.date, after)}
            </dt>
            <FieldComparison before={item[field]} after={after} />
          </div>
        )
      })}
    </dl>
  )
}

function ViewList({ title, views, compared }: { title: string; views: View[]; compared: View[] }) {
  return (
    <div className="linked-view-list">
      <h5>{title}</h5>
      {views.length ? (
        <ol>
          {views.map(({ name, kinds, layout, labels }) => {
            const other = compared.find((view) => view.name === name)
            return (
              <li key={name}>
                <strong>{name}</strong>
                <small>{[layoutNames[layout], ...kinds.map((kind) => kindNames[kind])].join(' · ')}</small>
                {fieldKeys.map((field) => {
                  if (!labels?.[field] && !other?.labels?.[field]) return null
                  return (
                    <span key={field}>
                      {fieldLabels[field]} label · {labels?.[field] ?? fieldLabels[field]}
                    </span>
                  )
                })}
              </li>
            )
          })}
        </ol>
      ) : (
        <p>No views</p>
      )}
    </div>
  )
}

function ProjectConversation({ project, dirtyIds, accounts, latest, reveal, approve }: Props) {
  const draft = useQuestionDraft(project.id)
  const { text: prompt, write: writePrompt } = draft
  const account = useDesignAccount(project.id, accounts)
  const [scope, setScope] = useState<ReadonlyMap<string, number>>(() => new Map())
  const [knownViews, setKnownViews] = useState(project.views)
  const preview = useRef<HTMLDetailsElement>(null)
  const composer = useRef<HTMLTextAreaElement>(null)
  const labels = useMemo(() => recordLabels(project.items), [project.items])
  const response = useRef<HTMLElement>(null)
  const [review, setReview] = useState<Review>()
  useEffect(() => {
    if (review && !review.applied) response.current?.scrollIntoView({ block: 'start' })
  }, [review])
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [selectViews, setSelectViews] = useState(false)
  const [asking, setAsking] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState('')
  const [applyError, setApplyError] = useState('')
  const retryNotice = useRef<HTMLParagraphElement>(null)
  const job = useRef<AbortController | null>(null)
  const committing = useRef(false)
  const opening = useRef(0)
  useEffect(
    () => () => {
      opening.current++
      job.current?.abort()
    },
    [],
  )

  const reviewLabels = useMemo(() => recordLabels(review?.base.items ?? []), [review?.base])
  // Build potentially long excerpts once per reply, outside the typing path.
  const citations = useMemo(() => {
    if (!review) return []
    const sources = new Map(review.items.map((item) => [item.id, item]))
    return review.proposal.citations.map(({ id, revision, quote }) => {
      const item = sources.get(id)!
      return { id, revision, quote, title: item.title, excerpt: quoteContext(item, quote) }
    })
  }, [review])
  const { items, tooLarge } = useMemo(() => {
    const items = scopedItems(project.items, new Set(scope.keys()))
    return { items, tooLarge: JSON.stringify(items).length > scopeLimit }
  }, [project.items, scope])
  const scopeChanged =
    items.length !== scope.size ||
    items.some(({ id, revision }) => scope.get(id) !== revision) ||
    !sameViews(knownViews, project.views)
  const canAsk =
    !scopeChanged &&
    draft.ready &&
    !draft.blocked &&
    !asking &&
    !applying &&
    !tooLarge &&
    !account.problem &&
    validPrompt(prompt) &&
    !!prompt.trim()

  const proposal = review?.proposal
  const viewChanges =
    proposal?.views && review && !sameViews(proposal.views, review.base.views) ? proposal.views : undefined
  const hasProposal = !!(proposal?.changes.length || viewChanges)
  const changes = proposal?.changes.filter(({ id }) => selected.has(id)) ?? []
  const dirty = new Set(dirtyIds)
  const blocked = changes.find(({ id }) => dirty.has(id))
  const stale = !!review && !currentProposal(review.base, project, review.items)
  const canApply =
    !asking &&
    !applying &&
    !!review &&
    !review.applied &&
    !stale &&
    !blocked &&
    (changes.length > 0 || (selectViews && !!viewChanges))

  const reasonId = useId()
  const actions = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const notice = retryNotice.current
    if (!notice || !applyError) return
    // A failed write can finish after the user has moved to another editor.
    const active = document.activeElement
    if (active !== document.body && !actions.current?.contains(active)) return
    notice.focus({ preventScroll: true })
    actions.current?.scrollIntoView({ block: 'nearest' })
  }, [applyError])
  const actionVisible = useRef(false)
  useLayoutEffect(() => {
    const button = actions.current?.querySelector('button')
    if (!button) return
    // A new warning inside a record can push the button off screen before
    // the layout effect below has a chance to measure its position.
    const observer = new IntersectionObserver((entries) => {
      actionVisible.current = entries[entries.length - 1].isIntersecting
    })
    observer.observe(button)
    return () => {
      observer.disconnect()
      actionVisible.current = false
    }
  }, [review])
  const target = blocked && review?.base.items.find((item) => item.id === blocked.id)
  const reason = stale
    ? 'Ask again to review the latest version before applying changes.'
    : target
      ? `“${reviewLabels.get(target.id) ?? target.title}” has an unfinished draft. Finish it or uncheck this record above.`
      : ''
  const returnToQuestion = review && stale && !review.applied && (
    <button
      type="button"
      className="btn"
      disabled={!draft.ready || asking || applying}
      onClick={() => {
        opening.current++
        if (!prompt) writePrompt(review.question)
        setSelected(new Set())
        setSelectViews(false)
        setApplyError('')
        setError('')
        composer.current?.focus()
        composer.current?.scrollIntoView({ block: 'center' })
      }}
    >
      {prompt ? 'Return to draft' : 'Reuse question'}
    </button>
  )
  useLayoutEffect(() => {
    // A peer can block Apply after the reviewer has scrolled past a long note.
    // Keep the reason and button together only if the action was in view.
    const el = actions.current
    if (!el || !reason) return
    const { top, left } = el.getBoundingClientRect()
    if (actionVisible.current || el.contains(document.elementFromPoint(left + 1, top + 1)))
      el.scrollIntoView({ block: 'nearest' })
  }, [reason])

  function stop() {
    job.current?.abort()
    job.current = null
    setAsking(false)
  }

  async function openCitation(citation: Citation, trigger: HTMLButtonElement) {
    const { id, revision } = citation
    // Keep the return destination consistent in WebKit, including pointer clicks.
    trigger.focus({ preventScroll: true })
    const request = ++opening.current
    try {
      const saved = await latest()
      // A slow local read can finish after someone has begun editing another
      // record. Only the link that still owns focus can open its source.
      if (request !== opening.current || document.activeElement !== trigger) return
      if (saved.items.find((record) => record.id === id)?.revision === revision) reveal(id, citation)
    } catch {
      if (request === opening.current)
        setError('Could not verify the saved record. Try opening the source again.')
    }
  }

  async function ask() {
    if (!canAsk || job.current || committing.current) return
    const controller = new AbortController()
    const { signal } = controller
    const question = prompt.trim()
    const base = structuredClone(project)
    opening.current++
    job.current = controller
    setAsking(true)
    setSelected(new Set())
    setSelectViews(false)
    setReview(undefined)
    setError('')
    setApplyError('')
    try {
      // Broadcasts can be delayed or missed while another window edits the plan.
      const saved = await latest()
      if (signal.aborted) return
      if (!currentProposal(base, saved, items)) {
        setError('The saved workspace changed. Check your selection and ask again. Nothing was sent.')
        return
      }
      const response = await deskRequest(
        '/linked-assist',
        {
          ...(account.account ? { account: account.account } : {}),
          prompt: question,
          items,
          views: base.views,
        },
        signal,
        'today',
        base.id,
      )
      if (signal.aborted) return
      const proposal = readProposal(response?.result, items)
      if (!proposal)
        throw Error('Relay returned a proposal that could not be verified against the selected records.')
      // An edit may have arrived while Codex was answering. Keep a stale
      // question available for retry and show which links can still be used.
      const current = await latest()
      if (signal.aborted) return
      setReview({ question: prompt, base, items, proposal, traceId: response.traceId })
      if (currentProposal(base, current, items)) writePrompt('')
    } catch (cause) {
      if (!signal.aborted) setError(cause instanceof Error ? cause.message : 'Could not ask Relay.')
    } finally {
      if (job.current === controller) {
        job.current = null
        setAsking(false)
      }
    }
  }

  async function apply() {
    if (!review || !canApply || committing.current || job.current) return
    committing.current = true
    setApplying(true)
    setError('')
    setApplyError('')
    try {
      if (selectViews && viewChanges) {
        await approve(review.base, changes, viewChanges)
        setKnownViews(viewChanges)
      } else await approve(review.base, changes)
      reviewTrace(
        'today',
        review.traceId,
        'applied',
        changes.length + Number(!!(selectViews && viewChanges)),
        review.base.revision + 1,
      )
      setReview({ ...review, applied: { changes, views: !!(selectViews && viewChanges) } })
      setSelected(new Set())
      setSelectViews(false)
    } catch (cause) {
      setApplyError(cause instanceof Error ? cause.message : 'Could not apply the selected changes.')
    } finally {
      committing.current = false
      setApplying(false)
    }
  }

  return (
    <section className="linked-conversation" aria-label="Workspace conversation">
      <h3>Workspace conversation</h3>
      <form
        className="linked-request"
        onSubmit={(event) => {
          event.preventDefault()
          void ask()
        }}
      >
        <label>
          Ask about this workspace
          <textarea
            ref={composer}
            rows={3}
            autoComplete="off"
            value={prompt}
            maxLength={promptLimit}
            placeholder="Ask about launch risks or propose changes…"
            readOnly={!draft.ready || asking || applying}
            onChange={(event) => writePrompt(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === 'Enter' &&
                (event.metaKey || event.ctrlKey) &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                void ask()
              }
            }}
          />
        </label>
        {draft.error && (
          <div className="linked-draft-warning" role="alert">
            <p>{draft.error}</p>
            {!draft.blocked && (
              <button
                type="button"
                className="btn"
                disabled={!draft.ready || asking || applying}
                onClick={() => void draft.retry()}
              >
                Retry
              </button>
            )}
          </div>
        )}
        {!prompt && draft.copies.length > 0 && (
          <div className="linked-draft-recovery">
            <p>Unsent questions from closed windows. Resume with no records selected.</p>
            {draft.copies.map((copy) => (
              <button
                key={copy.key}
                type="button"
                className="btn"
                disabled={!draft.ready || asking || applying}
                onClick={async () => {
                  if (!(await draft.resume(copy))) return
                  setScope(new Map())
                  setKnownViews(project.views)
                  setSelected(new Set())
                  setSelectViews(false)
                  setReview(undefined)
                  setError('')
                }}
              >
                Resume question · {new Date(copy.at).toLocaleString()}
              </button>
            ))}
          </div>
        )}
        <fieldset disabled={asking || applying}>
          <legend>Records to send</legend>
          <p>
            Codex receives your question, current views and selected saved records, including notes.
            Unfinished edits stay on this device.
          </p>
          {project.items.length ? (
            <ul className="linked-request-scope">
              {project.items.map((item) => (
                <li key={item.id}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={'Include ' + (labels.get(item.id) ?? item.title)}
                      checked={scope.has(item.id)}
                      onChange={(event) => {
                        const next = new Map(scope)
                        if (event.target.checked) next.set(item.id, item.revision)
                        else next.delete(item.id)
                        setScope(next)
                      }}
                    />
                    <span>
                      {labels.get(item.id) ?? item.title}
                      <small>
                        {kindNames[item.kind]}
                        {scope.has(item.id) && scope.get(item.id) !== item.revision && ' · Changed'}
                        {dirty.has(item.id) && ' · Saved version only'}
                      </small>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p>No saved records in this workspace.</p>
          )}
          <p className="linked-request-summary">
            {items.length} of {project.items.length} records selected
          </p>
          {!!project.views.length && (
            <p className="linked-request-summary">
              Current views · {project.views.map(({ name }) => name).join(', ')}
            </p>
          )}
          {scopeChanged && (
            <div className="linked-draft-warning">
              <p role="alert">Selected records or views changed. Check what will be sent before asking.</p>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setScope(new Map(items.map(({ id, revision }) => [id, revision])))
                  setKnownViews(project.views)
                  setError('')
                  if (preview.current) {
                    preview.current.open = true
                    preview.current.querySelector('summary')?.focus()
                  }
                }}
              >
                Review updated selection
              </button>
            </div>
          )}
          <details className="linked-preview" ref={preview}>
            <summary>Preview data for Codex</summary>
            <pre tabIndex={0}>
              {JSON.stringify(
                { prompt: draft.blocked ? '' : prompt.trim(), items, views: project.views },
                null,
                2,
              )}
            </pre>
          </details>
        </fieldset>
        {tooLarge && (
          <p role="alert">
            Select fewer records. The request can include up to 48,000 characters of record data.
          </p>
        )}
        {account.problem && <p role="alert">{account.problem}</p>}
        <div className="linked-conversation-actions">
          <DesignAccount selection={account} disabled={asking || applying} />
          {asking ? (
            <button type="button" className="btn" onClick={stop}>
              Stop
            </button>
          ) : (
            <button type="submit" className="btn primary" disabled={!canAsk}>
              <SendHorizontal size={15} aria-hidden="true" /> Ask Relay
            </button>
          )}
        </div>
      </form>
      {asking && <p role="status">Waiting for Relay…</p>}
      {error && (
        <p className="linked-conversation-error" role="alert">
          {error}
        </p>
      )}

      {review && (
        <section className="linked-answer" aria-label="Relay response" key={review.question} ref={response}>
          <p className="linked-question">{review.question.trim()}</p>
          {stale && !review.applied && (
            <p role="alert">
              This workspace changed since the request. Ask again to review the latest records and views.
            </p>
          )}
          {!hasProposal && returnToQuestion}
          {review.proposal.uncertainty === 'conflict' ? (
            <strong>Sources disagree</strong>
          ) : review.proposal.uncertainty === 'insufficient' ? (
            <strong>Missing or ambiguous information</strong>
          ) : !review.proposal.citations.length && !review.proposal.views ? (
            <small>No supporting records cited.</small>
          ) : null}
          <p className="linked-answer-text">{review.proposal.answer}</p>
          {!!citations.length && (
            <ul className="linked-citations" aria-label="Citations">
              {citations.map(({ id, revision, quote, title, excerpt }, index) => {
                const changed = project.items.find((record) => record.id === id)?.revision !== revision
                return (
                  <li key={`${id}:${index}`}>
                    <button
                      type="button"
                      className="link"
                      disabled={changed}
                      onClick={(event) => void openCitation({ id, revision, quote }, event.currentTarget)}
                    >
                      <span>
                        {reviewLabels.get(id) ?? title} <ArrowUpRight size={13} aria-hidden="true" />
                      </span>
                      <q>{excerpt}</q>
                    </button>
                    {changed && <small>This record has changed.</small>}
                  </li>
                )
              })}
            </ul>
          )}
          {review.applied ? (
            <p role="status">{receipt(review.base, project, review.applied)}</p>
          ) : (
            hasProposal && (
              <section
                className="linked-proposal"
                aria-label="Review proposed changes"
                onChange={() => setApplyError('')}
              >
                <h4>Review proposed changes</h4>
                {review.proposal.changes.map((change) => {
                  const item = review.base.items.find(({ id }) => id === change.id)!
                  const checked = !stale && selected.has(item.id)
                  const draft = dirty.has(item.id)
                  return (
                    <div key={change.id} className="linked-record-proposal">
                      <label>
                        <input
                          type="checkbox"
                          aria-label={'Apply changes to ' + (reviewLabels.get(item.id) ?? item.title)}
                          checked={checked}
                          disabled={asking || applying || stale || (draft && !checked)}
                          onChange={(event) => setSelected(toggle(selected, item.id, event.target.checked))}
                        />
                        <strong>{reviewLabels.get(item.id) ?? item.title}</strong>
                      </label>
                      {draft && <p>Save or discard this record’s edits before applying changes to it.</p>}
                      <p>{change.reason}</p>
                      <FieldChanges item={item} change={change} />
                    </div>
                  )
                })}
                {viewChanges && (
                  <div className="linked-view-proposal">
                    <label>
                      <input
                        type="checkbox"
                        checked={!stale && selectViews}
                        disabled={asking || applying || stale}
                        onChange={(event) => setSelectViews(event.target.checked)}
                      />
                      <strong>Replace current views</strong>
                    </label>
                    <div className="linked-view-comparison">
                      <ViewList title="Current views" views={review.base.views} compared={viewChanges} />
                      <ViewList title="Proposed views" views={viewChanges} compared={review.base.views} />
                    </div>
                  </div>
                )}
                <div className="linked-apply" ref={actions}>
                  {applyError && !reason && (
                    <p ref={retryNotice} tabIndex={-1} className="linked-conversation-error" role="alert">
                      {applyError}
                    </p>
                  )}
                  {reason && (
                    <p role="status" id={reasonId}>
                      {reason}
                    </p>
                  )}
                  {returnToQuestion}
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!canApply}
                    aria-describedby={reason ? reasonId : undefined}
                    onClick={() => void apply()}
                  >
                    {applying ? 'Applying…' : 'Apply selected'}
                  </button>
                </div>
              </section>
            )
          )}
        </section>
      )}
    </section>
  )
}

export default function Conversation(props: Props) {
  return <ProjectConversation key={props.project.id} {...props} />
}
