import { useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, GitBranch } from 'lucide-react'
import type { GitHubProps } from './GitHub'
import { DraftAction, RelatedTasks } from './RelatedTasks'
import { linkedOwnerVersion, linkedTasks, type Completion, type GitHubDraftPanel } from './taskLinks'
import { draftContext, label, stateOf, type Detail, type Selection } from './model'
import { Heading, ItemIcon, Notice, Signal, useRead } from './Shared'
import { PersonalReview, TrackingControls } from './Tracking'
import { TrackingConflict } from './WatchReview'
import { ambiguousChecks, changes, refreshWatch, type Signals } from './watch'
import { observedFollowUp, threadFollowUp } from './followUp'
import { originFailure, readDetail } from './readDetail'
import { InlineReviews } from './InlineReviews'
import { TrackedRepair } from './TrackedRepair'
import type { Target, Tracking } from './useWatches'

function Evidence({ item, ref }: { item: Detail; ref: Ref<HTMLElement> }) {
  return (
    <section className="gh-evidence" ref={ref} tabIndex={-1} aria-label="PR checks and reviews">
      <div>
        <h3>
          Checks <Signal state={item.checksState} fallback="No status" />
        </h3>
        {ambiguousChecks(item) && (
          <p className="gh-partial">
            Some checks share a name. A complete set of check IDs is needed to compare these runs. Verify
            failures on GitHub.
          </p>
        )}
        {item.checks?.length ? (
          item.checks.map((check, index) => (
            <div key={index} className="gh-fact">
              <span>
                {check.name}
                {check.id && item.checks?.some((other) => other !== check && other.name === check.name) && (
                  <code className="gh-check-id">{check.id}</code>
                )}
              </span>
              <Signal state={check.state} />
            </div>
          ))
        ) : (
          <p>No check results available for this head commit.</p>
        )}
      </div>
      <div>
        <h3>
          Reviews <Signal state={item.reviewDecision} fallback="No decision" />
        </h3>
        {item.reviews?.length ? (
          item.reviews.map((review, index) => (
            <div key={index} className="gh-review">
              <div className="gh-fact">
                <strong>@{review.author}</strong>
                <Signal state={review.state} />
              </div>
              {(review.submittedAt || review.oid) && (
                <div className="gh-review-meta">
                  {review.submittedAt && (
                    <time dateTime={review.submittedAt}>
                      {new Date(review.submittedAt).toLocaleDateString()}
                    </time>
                  )}
                  {review.oid && <code title={review.oid}>{review.oid.slice(0, 8)}</code>}
                  {review.oid && item.oid && review.oid !== item.oid && <span>Different revision</span>}
                </div>
              )}
              {review.body && <p className="gh-prose">{review.body}</p>}
            </div>
          ))
        ) : (
          <p>No review summaries reported.</p>
        )}
      </div>
    </section>
  )
}

function Summary({
  item,
  children,
  tracked,
  reviewThread,
}: {
  item: Detail
  children: ReactNode
  tracked: boolean
  reviewThread?: (id: string) => void
}) {
  const evidence = useRef<HTMLElement>(null)
  const inline = useRef<HTMLElement>(null)
  function jump(target: HTMLElement | null) {
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'start' })
  }
  const pr = item.kind === 'pr'
  return (
    <div className="gh-summary">
      <div className="gh-item-title">
        <ItemIcon item={item} />
        <h2>
          {item.title} <span>#{item.number}</span>
        </h2>
      </div>
      <div className="gh-meta">
        <strong className={'gh-' + stateOf(item).toLowerCase()}>
          {label(stateOf(item))} {pr ? 'pull request' : 'issue'}
        </strong>
        <span>@{item.author}</span>
        <time dateTime={item.updatedAt}>Updated {new Date(item.updatedAt).toLocaleString()}</time>
        {pr && tracked && (
          <button type="button" className="link" onClick={() => jump(evidence.current)}>
            Checks &amp; reviews ↓
          </button>
        )}
        {pr && !!item.threads?.length && (
          <button type="button" className="link" onClick={() => jump(inline.current)}>
            Inline reviews ↓
          </button>
        )}
      </div>
      {children}
      {pr && (
        <div className="gh-branch">
          <GitBranch size={14} />
          <code>{item.head}</code>
          <ArrowRight aria-label="into" size={13} />
          <code>{item.base}</code>
          {item.oid && (
            <a
              title={item.oid}
              href={item.url + '/commits/' + item.oid}
              target="_blank"
              rel="noopener noreferrer"
            >
              {item.oid.slice(0, 8)}
              <ExternalLink size={12} />
            </a>
          )}
          {item.state === 'OPEN' && (
            <span>
              Merge status <Signal state={item.mergeState} fallback="Unknown" />
            </span>
          )}
        </div>
      )}
      {item.truncated && (
        <p className="gh-partial">
          Some details were shortened. Open the item on GitHub for the full record.
        </p>
      )}
      <div className={pr ? 'gh-detail-grid' : undefined}>
        <div>
          <h3>Description</h3>
          {!!item.labels.length && (
            <div className="gh-tags">
              {item.labels.map((name, index) => (
                <span key={index}>{name}</span>
              ))}
            </div>
          )}
          <p className="gh-prose">{item.body || 'No description provided.'}</p>
        </div>
        {pr && <Evidence item={item} ref={evidence} />}
      </div>
      {pr && <InlineReviews ref={inline} item={item} review={reviewThread} />}
    </div>
  )
}

type ItemProps = GitHubProps & { selected: Target; tracking: Tracking; repo: string }

type Snapshot = { at: Date; previous?: Signals; completed: Map<string, Completion>; priorMark?: string }

// A local completion and the fetched rollup have independent provenance. The
// editable task reference is never used to infer a revision or a check result.
function CheckSnapshot({
  item,
  snapshot,
  stale,
  reload,
}: {
  item: Detail
  snapshot: Snapshot
  stale?: Completion
  reload: () => void
}) {
  const { previous, at } = snapshot
  const different =
    previous && ((previous.oid && previous.oid !== item.oid) || previous.checksState !== item.checksState)
  function result({ checksState, oid }: Pick<Signals, 'checksState' | 'oid'>) {
    return (
      <span title={oid}>
        {checksState ? label(checksState) : 'No status'}
        {oid && ' at ' + oid.slice(0, 8)}
      </span>
    )
  }
  return (
    <section className="gh-check-snapshot" aria-label="GitHub check snapshot">
      <div>
        <strong>GitHub checks</strong> · <time dateTime={at.toISOString()}>{at.toLocaleString()}</time>
        {different && <div>Previous read · {result(previous)}</div>}
        <div>Latest read · {result(item)}</div>
        {stale && (
          <div role="status">
            {stale.run && <strong>{stale.run} · </strong>}A linked {stale.kind} completed since this read
            began. Refresh to check the PR.
          </div>
        )}
      </div>
      <button className="btn" onClick={reload}>
        Refresh checks
      </button>
    </section>
  )
}

function FollowUp({
  item,
  checkSnapshot,
  act,
  p,
  panel,
  open,
  tracking,
  selected,
  repo,
  onOpenTask,
  foreground,
  reload,
  busy,
  error,
}: ItemProps & {
  item?: Detail
  checkSnapshot?: Snapshot
  reload: () => void
  busy: boolean
  error?: string
}) {
  const github = useMemo(
    () => ({ repo, kind: selected.kind, number: selected.number }),
    [repo, selected.kind, selected.number],
  )
  const work = useMemo(() => linkedTasks(p, github), [p, github])
  const { tasks, unfinished, scope, completed } = work
  const watch = tracking.find(selected)
  const people = p.workers.filter((w) => !w.archived)
  const [preview, setPreview] = useState(false)
  const [chosen, setChosen] = useState(watch?.worker ?? panel.worker ?? people[0]?.id)
  const [include, setInclude] = useState<Selection>({
    description: false,
    checks: true,
    reviews: false,
  })
  const owner = people.find((w) => w.id === (watch?.worker ?? chosen))
  const worker = owner?.id
  const ownerVersion = linkedOwnerVersion(owner)
  function draft(contextDraft: string) {
    if (!tracking.synchronized()) {
      setChanged(true)
      return
    }
    const next: GitHubDraftPanel = {
      kind: 'task',
      worker,
      contextDraft,
      evidenceKind: 'github',
      github,
      expectedGitHub: scope,
      ...(watch?.kind === 'pr' && { watchSignals: watch.current ?? watch.baseline }),
    }
    open(next)
  }

  // Only the selected source enters the preview. Keep the thread ID through
  // the explicit refresh so a move off the page cannot select another row.
  const [review, setReview] = useState<{ version: string; thread?: string }>()
  const tracked = useMemo(() => item && watch && observedFollowUp(item, watch), [item, watch])
  function snapshot(thread?: string) {
    const source = thread === undefined ? tracked : item && threadFollowUp(item, thread)
    if (!source || !worker) return
    const hasReference = (text: string) =>
      tasks.some((task) => task.evidence?.kind === 'github' && task.evidence.text === text)
    const repeated = hasReference(source.text)
      ? 'A linked task already has this reference.'
      : 'legacyText' in source && source.legacyText && hasReference(source.legacyText)
        ? 'A linked task has matching evidence without a recorded base branch.'
        : 'legacyChecks' in source && source.legacyChecks.some(hasReference)
          ? 'A linked task has similar check results without recorded job IDs.'
          : undefined
    const version = JSON.stringify([scope, worker, ownerVersion, repeated, source.version])
    return { text: source.text, repeated, version }
  }
  function beginReview(thread?: string) {
    const selection = snapshot(thread)
    if (!selection) return
    setChanged(false)
    setReview({ thread, version: selection.version })
  }
  const change = snapshot(review?.thread)
  const { version, repeated } = change ?? {}
  // A repair may start and finish during the read, leaving the same unfinished set.
  const staleChecks = checkSnapshot && [...completed].find(([id]) => !checkSnapshot.completed.has(id))?.[1]
  const [changed, setChanged] = useState(false)
  const confirming = useRef(false)
  const finish = useEffectEvent(() => {
    if (change) draft(change.text)
  })
  // Reuse the explicit detail refresh. A failed read, hidden panel, changed
  // assignment or stale observation consumes the intent without opening a task.
  useLayoutEffect(() => {
    if (!review || (busy && confirming.current && !tracking.conflict && foreground !== false)) return
    const matches = foreground !== false && version === review.version
    if (matches && !confirming.current) return
    confirming.current = false
    setReview(undefined)
    if (matches && !staleChecks) finish()
    else setChanged(!busy && !error && foreground !== false)
  }, [review, busy, version, error, foreground, staleChecks, tracking.conflict])

  // Hold the user's choices through refreshes, without showing a stale draft.
  if (!item) return null
  // An empty project has an Add agent step in the task form. Never silently
  // substitute another agent if the selected owner goes away.
  const needsOwner = !owner && (!!watch || people.length > 0)
  const repair = (failed?: string[]) => (
    <TrackedRepair
      key={JSON.stringify([p.id, repo, item.number, item.oid, failed])}
      p={p}
      repo={repo}
      item={item}
      act={act}
      open={open}
      failed={failed}
      scope={scope}
      synchronized={tracking.synchronized}
      inactive={busy || !!staleChecks || foreground === false || tracking.conflict}
      separate={!!(unfinished.length || work.activeMissions.length || work.staleMissions.length)}
    />
  )
  const links = (
    <RelatedTasks
      work={work}
      workers={p.workers}
      onOpenTask={onOpenTask}
      openMission={(id) => open({ kind: 'missions', id })}
    />
  )
  if (review && review.version === version && change && owner) {
    const separate = unfinished.length > 0 || !!repeated || work.runs.length > 0
    return (
      <>
        <div className="gh-scroll" key="follow-up">
          <div className="gh-preview">
            <h3>Follow-up for {owner.name}</h3>
            <p>
              {review.thread
                ? 'Refresh to check the displayed excerpts and PR head against GitHub.'
                : 'Refresh to check this snapshot against GitHub.'}{' '}
              Add your own goal in the task form.
            </p>
            {separate && (
              <div className="gh-partial" role="status">
                {repeated ||
                  (work.staleMissions.length
                    ? 'Some linked mission stages are unavailable.'
                    : 'Unfinished work is linked to this PR.')}{' '}
                Review it before drafting separate work.
              </div>
            )}
            {links}
            {!review.thread && repair(tracked?.failed)}
            <pre>{change.text}</pre>
          </div>
        </div>
        <div className="gh-task-bar">
          <button className="btn" autoFocus onClick={() => setReview(undefined)}>
            Cancel
          </button>
          <button
            className="btn primary"
            onClick={() => {
              if (confirming.current) return
              confirming.current = true
              reload()
            }}
          >
            {separate ? 'Refresh & draft separate task' : 'Refresh & draft'}
          </button>
        </div>
      </>
    )
  }
  const delta = watch?.current ? ['Tracked changes', ...changes(watch), ''].join('\n') : ''
  const contextDraft = delta + draftContext(item, include)
  function option(key: keyof Selection, name: string) {
    return (
      <label>
        <input
          type="checkbox"
          checked={include[key]}
          onChange={(e) => setInclude({ ...include, [key]: e.target.checked })}
        />
        {name}
      </label>
    )
  }
  return (
    <>
      <div className="gh-scroll" key={preview ? 'preview' : 'item'}>
        {preview ? (
          <div className="gh-preview">
            <h3>GitHub reference</h3>
            <p>
              {owner ? (
                <>
                  Draft for <strong>{owner.name}</strong>. Add your instructions in the task form.
                </>
              ) : needsOwner ? (
                'Owner unavailable. Return to item details to choose an active agent.'
              ) : (
                'Add an agent in the task form to continue with this reference.'
              )}
            </p>
            <p>You can edit or remove this reference separately from the GitHub link.</p>
            {links}
            <pre>{contextDraft}</pre>
          </div>
        ) : (
          <Summary item={item} tracked={!!watch} reviewThread={worker ? beginReview : undefined}>
            {changed && (
              <p className="gh-partial" role="alert">
                PR changed, or the owner or linked work changed. Review the latest details before drafting.
              </p>
            )}
            <TrackingControls
              review={tracked && worker ? () => beginReview() : undefined}
              item={item}
              tracking={tracking}
              people={people}
              worker={worker}
              choose={setChosen}
            />
            {repair()}
            {watch && item.kind === 'pr' && checkSnapshot && (
              <PersonalReview
                item={item}
                at={checkSnapshot.at}
                watch={watch}
                tracking={tracking}
                stale={!!staleChecks || foreground === false}
                priorMark={checkSnapshot.priorMark}
              />
            )}
            {watch && item.kind === 'pr' && checkSnapshot && completed.size > 0 && (
              <CheckSnapshot item={item} snapshot={checkSnapshot} stale={staleChecks} reload={reload} />
            )}
            {links}
          </Summary>
        )}
      </div>
      <div className="gh-task-bar">
        <div className="gh-options" role="group" aria-label="Include in task reference">
          <strong>Include</strong>
          <span>Source &amp; status</span>
          {item.body && option('description', 'Description')}
          {!!item.checks?.length && option('checks', 'Checks')}
          {!!item.reviews?.length && option('reviews', 'Reviews')}
        </div>
        <button className="btn" aria-pressed={preview} onClick={() => setPreview(!preview)}>
          {preview ? 'Item details' : 'Preview reference'}
        </button>
        <button className="btn" onClick={() => open({ kind: 'missions', tab: 'plan', github })}>
          Plan mission
        </button>
        <DraftAction
          key={ownerVersion}
          scope={scope}
          count={unfinished.length}
          owner={owner}
          disabled={needsOwner}
          draft={() => draft(contextDraft)}
        />
      </div>
    </>
  )
}

export function ItemDetail(props: ItemProps & { back: () => void }) {
  const { act, close, selected, repo, back, tracking } = props
  const { number, kind } = selected
  const overview = props.panel.tab === 'overview'
  const backLabel = props.parentPanel?.kind === 'missions' ? 'Back to mission' : 'Back to task'
  const repeated =
    overview && props.snapshot?.projects.some((p) => p.id !== props.p.id && p.cwd === props.p.cwd)
  const { value, busy, error, reload, at } = useRead(async () => {
    const before = tracking.records
    const watch = tracking.find(selected)
    const observed = watch?.current ?? watch?.baseline
    // Legacy list records could retain an earlier head for a changed rollup.
    const previous =
      observed && !observed.baseHash && !observed.checksHash
        ? { state: observed.state, checksState: observed.checksState }
        : observed
    // Capture at request start. A task can finish while gh is still reading.
    const { completed } = linkedTasks(props.p, { repo, kind, number })
    const { item, origin } = await readDetail(act, { repo, kind, number })
    return { item, before, origin, previous, completed, priorMark: JSON.stringify(watch?.reviewed) }
  })
  const watch = tracking.find(selected)
  const compare = useEffectEvent(() => {
    if (value) tracking.observe([value.item], value.before)
    else if (originFailure(error)) tracking.originUnavailable()
  })
  useLayoutEffect(() => {
    compare()
  }, [value, error])
  // Recovering tracking never makes an earlier detail fresh, even if the
  // other tab stopped watching this item altogether.
  const [needsRead, setNeedsRead] = useState(false)
  useLayoutEffect(() => {
    if (tracking.conflict) setNeedsRead(true)
  }, [tracking.conflict])
  const refresh = () => {
    setNeedsRead(tracking.conflict)
    reload()
  }
  const stale =
    tracking.conflict || needsRead || (value && watch && refreshWatch(watch, value.item) !== watch)
  return (
    <>
      <Heading repo={repo} close={close} reload={refresh} busy={busy} />
      <div className="gh-actions">
        <button autoFocus onClick={back}>
          <ArrowLeft size={14} />
          {overview ? 'Back to overview' : props.panel.github ? backLabel : 'Back to list'}
        </button>
        {overview && (
          <span className="gh-checkout">
            {props.p.name} · {props.p.cwd}
            {repeated && ' · ' + props.p.id}
          </span>
        )}
        {value && (
          <a href={value.item.url} target="_blank" rel="noopener noreferrer">
            Open on GitHub <ExternalLink size={13} />
          </a>
        )}
      </div>
      {busy ? (
        <Notice title={'Loading #' + number + '…'} loading />
      ) : tracking.conflict ? (
        <div className="gh-tracked-hint">
          <TrackingConflict recovery={tracking.recovery} />
        </div>
      ) : error ? (
        <Notice title={'Couldn’t read #' + number} message={error} retry={refresh} />
      ) : stale ? (
        <Notice
          title="Refresh this item"
          message="Tracking changed in another view. Refresh before drafting or acknowledging changes."
          retry={refresh}
        />
      ) : null}
      <FollowUp
        {...props}
        busy={busy}
        reload={reload}
        error={error}
        repo={value?.origin ?? repo}
        item={stale ? undefined : value?.item}
        checkSnapshot={
          value &&
          at && { at, completed: value.completed, previous: value.previous, priorMark: value.priorMark }
        }
      />
    </>
  )
}
