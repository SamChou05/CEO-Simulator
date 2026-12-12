import { useState } from 'react'
import { ArrowLeft, ArrowRight, ExternalLink, GitBranch, Plus } from 'lucide-react'
import type { DetailProps } from '../types'
import { draftContext, label, stateOf, type Detail, type Item, type Selection } from './model'
import { Heading, ItemIcon, Notice, Signal, useRead } from './Shared'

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

function Summary({ item }: { item: Detail }) {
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

function FollowUp({ item, p, panel, open }: DetailProps & { item: Detail }) {
  const [preview, setPreview] = useState(false)
  const [include, setInclude] = useState<Selection>({
    description: false,
    checks: !!item.checks?.length,
    reviews: false,
  })
  const contextDraft = draftContext(item, include)
  const people = p.workers.filter((w) => !w.archived)
  const worker = people.find((w) => w.id === panel.worker)?.id || people[0]?.id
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
            <h3>Task context</h3>
            <p>
              Review the excerpts below. You can edit the context and choose the goal and agent in the task
              draft.
            </p>
            <pre>{contextDraft}</pre>
          </div>
        ) : (
          <Summary item={item} />
        )}
      </div>
      <div className="gh-task-bar">
        <div className="gh-options" role="group" aria-label="Include in task context">
          <strong>Include</strong>
          <span>Source &amp; status</span>
          {item.body && option('description', 'Description')}
          {!!item.checks?.length && option('checks', 'Checks')}
          {!!item.reviews?.length && option('reviews', 'Reviews')}
        </div>
        <button className="btn" aria-pressed={preview} onClick={() => setPreview(!preview)}>
          {preview ? 'Item details' : 'Preview context'}
        </button>
        <button className="btn primary" onClick={() => open({ kind: 'task', worker, contextDraft })}>
          <Plus size={15} />
          Draft task
        </button>
      </div>
    </>
  )
}

export function ItemDetail(props: DetailProps & { repo: string; selected: Item; back: () => void }) {
  const { act, close, selected, repo, back } = props
  const { number, kind, url } = selected
  const { value, busy, error, reload } = useRead<{ repo: string; item: Detail }>(() =>
    act('githubDetail', { repo, kind, number }),
  )
  return (
    <>
      <Heading repo={repo} close={close} reload={reload} busy={busy} />
      <div className="gh-actions">
        <button autoFocus onClick={back}>
          <ArrowLeft size={14} />
          Back to list
        </button>
        <a href={url} target="_blank" rel="noopener noreferrer">
          Open on GitHub <ExternalLink size={13} />
        </a>
      </div>
      {busy ? (
        <Notice title={'Loading #' + number + '…'} loading />
      ) : error ? (
        <Notice title={'Couldn’t read #' + number} message={error} retry={reload} />
      ) : (
        value && <FollowUp {...props} item={value.item} />
      )}
    </>
  )
}
