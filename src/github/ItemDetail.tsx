import { useEffectEvent, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, GitBranch } from 'lucide-react'
import type { GitHubProps } from './GitHub'
import { DraftAction, RelatedTasks } from './RelatedTasks'
import { linkedTasks, type GitHubDraftPanel } from './taskLinks'
import { draftContext, label, stateOf, type Detail, type Selection } from './model'
import { Heading, ItemIcon, Notice, Signal, useRead } from './Shared'
import { TrackingControls } from './Tracking'
import { changes, refreshWatch } from './watch'
import type { Target, Tracking } from './useWatches'

function Evidence({ item }: { item: Detail }) {
  return (
    <div className="gh-evidence">
      <div>
        <h3>
          Checks <Signal state={item.checksState} fallback="No status" />
        </h3>
        {item.checks?.length ? (
          item.checks.map((check, index) => (
            <div key={index} className="gh-fact">
              <span>{check.name}</span>
              <Signal state={check.state} />
            </div>
          ))
        ) : (
          <p>No checks reported for this head commit.</p>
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
          <p>No reviews reported.</p>
        )}
      </div>
    </div>
  )
}

function Summary({ item, children }: { item: Detail; children: ReactNode }) {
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
        {pr && <Evidence item={item} />}
      </div>
    </div>
  )
}

type ItemProps = GitHubProps & { selected: Target; tracking: Tracking; repo: string }

function FollowUp({
  item,
  p,
  panel,
  open,
  tracking,
  selected,
  repo,
  onOpenTask,
}: ItemProps & { item?: Detail }) {
  const github = useMemo(
    () => ({ repo, kind: selected.kind, number: selected.number }),
    [repo, selected.kind, selected.number],
  )
  const { tasks, unfinished, scope } = useMemo(() => linkedTasks(p, github), [p, github])
  const watch = tracking.find(selected)
  const people = p.workers.filter((w) => !w.archived)
  const [preview, setPreview] = useState(false)
  const [chosen, setChosen] = useState(watch?.worker ?? panel.worker ?? people[0]?.id)
  const [include, setInclude] = useState<Selection>({
    description: false,
    checks: true,
    reviews: false,
  })
  // Hold the user's choices through refreshes, without showing a stale draft.
  if (!item) return null
  const delta = watch?.current ? ['Tracked changes', ...changes(watch), ''].join('\n') : ''
  const contextDraft = delta + draftContext(item, include)
  const owner = people.find((w) => w.id === (watch?.worker ?? chosen))
  const worker = owner?.id
  // An empty project has an Add agent step in the task form. Never silently
  // substitute another agent if the selected owner goes away.
  const needsOwner = !owner && (!!watch || people.length > 0)
  const links = <RelatedTasks tasks={tasks} workers={p.workers} onOpenTask={onOpenTask} />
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
          <Summary item={item}>
            <TrackingControls
              item={item}
              tracking={tracking}
              people={people}
              worker={worker}
              choose={setChosen}
            />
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
          scope={scope}
          count={unfinished.length}
          owner={owner}
          disabled={needsOwner}
          draft={() => {
            const draft: GitHubDraftPanel = {
              kind: 'task',
              worker,
              contextDraft,
              evidenceKind: 'github',
              github,
              expectedGitHub: scope,
            }
            open(draft)
          }}
        />
      </div>
    </>
  )
}

export function ItemDetail(props: ItemProps & { back: () => void }) {
  const { act, close, selected, repo, back, tracking } = props
  const { number, kind } = selected
  const { value, busy, error, reload } = useRead(async () => {
    const before = tracking.records
    const response = await act('githubDetail', { repo, kind, number })
    const item: Detail = response?.item
    const origin = response?.repo
    if (
      typeof origin !== 'string' ||
      origin.toLowerCase() !== repo.toLowerCase() ||
      item?.kind !== kind ||
      item.number !== number ||
      item.url !== `https://github.com/${origin}/${kind === 'pr' ? 'pull' : 'issues'}/${number}`
    )
      throw new Error('The item or repository changed. Check the project origin and refresh GitHub.')
    return { item, before, origin }
  })
  const watch = tracking.find(selected)
  const compare = useEffectEvent(() => {
    if (value) tracking.observe([value.item], value.before)
  })
  useLayoutEffect(() => {
    compare()
  }, [value])
  const stale = value && watch && refreshWatch(watch, value.item) !== watch
  return (
    <>
      <Heading repo={repo} close={close} reload={reload} busy={busy} />
      <div className="gh-actions">
        <button autoFocus onClick={back}>
          <ArrowLeft size={14} />
          {props.panel.github ? 'Back to task' : 'Back to list'}
        </button>
        {value && (
          <a href={value.item.url} target="_blank" rel="noopener noreferrer">
            Open on GitHub <ExternalLink size={13} />
          </a>
        )}
      </div>
      {busy ? (
        <Notice title={'Loading #' + number + '…'} loading />
      ) : error ? (
        <Notice title={'Couldn’t read #' + number} message={error} retry={reload} />
      ) : stale ? (
        <Notice
          title="Refresh this item"
          message="Tracking changed in another view. Refresh before drafting or acknowledging changes."
          retry={reload}
        />
      ) : null}
      <FollowUp {...props} repo={value?.origin ?? repo} item={stale ? undefined : value?.item} />
    </>
  )
}
