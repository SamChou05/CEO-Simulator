import { useId, type Ref } from 'react'
import { ExternalLink, MessagesSquare } from 'lucide-react'
import { discussionUrl } from '../../server/github/ref.mjs'
import type { Detail, ReviewThread } from './model'
import './inlineReviews.css'

function threadLocation({ line, originalLine, side, outdated }: ReviewThread) {
  const position =
    originalLine && (outdated || !line) ? 'Original line ' + originalLine : line ? 'Line ' + line : ''
  const column = side === 'LEFT' ? 'Left side' : side === 'RIGHT' ? 'Right side' : ''
  return [position, column].filter(Boolean).join(' · ')
}

export function InlineReviews({
  item,
  review,
  ref,
}: {
  item: Detail
  review?: (id: string) => void
  ref: Ref<HTMLElement>
}) {
  const prefix = useId()
  const { threads, threadCount, threadsPartial } = item
  const linked = threads?.some((thread) => discussionUrl(item.url, thread.url))
  const knownHead = !!item.oid && /^[a-f0-9]{40}$/i.test(item.oid)
  return (
    <section className="gh-inline" aria-label="Inline reviews" tabIndex={-1} ref={ref}>
      <h3>
        <MessagesSquare size={15} aria-hidden="true" />
        Inline reviews
        {!!threads?.length && (
          <span>
            {threads.length}
            {threadCount ? ' of ' + threadCount : ''} shown
          </span>
        )}
      </h3>
      {!threads ? (
        <p>Inline reviews unavailable. Open the PR on GitHub to check the discussion.</p>
      ) : threadsPartial ? (
        <p className="gh-partial">
          Partial results. Open the PR on GitHub for omitted threads or shortened details.
        </p>
      ) : !threads.length ? (
        <p>No inline reviews reported.</p>
      ) : null}
      {linked && !knownHead && (
        <p className="gh-partial">Refresh to verify the PR head before drafting a follow-up.</p>
      )}
      {linked && !review && <p className="gh-partial">Add or choose an active owner to draft a follow-up.</p>}
      {linked && review && knownHead && (
        <p className="gh-inline-hint">
          Choose <strong>Review follow-up</strong> to preview a single thread as a task reference.
        </p>
      )}
      {threads?.map((thread, index) => {
        const locationId = prefix + index
        const link = discussionUrl(item.url, thread.url)
        return (
          <article key={thread.id} aria-labelledby={locationId}>
            <div>
              <div className="gh-inline-file" id={locationId}>
                <code>{thread.path}</code>
                <span>{threadLocation(thread)}</span>
              </div>
              <div className="gh-inline-meta">
                <strong className={thread.resolved ? 'gh-inline-resolved' : ''}>
                  {thread.resolved ? 'Resolved' : 'Unresolved'}
                </strong>
                {thread.outdated && <span>Outdated</span>}
                {thread.commentCount ? (
                  <span>
                    {thread.comments.length} of {thread.commentCount} comments
                  </span>
                ) : (
                  thread.partial && <span>Partial discussion</span>
                )}
              </div>
              {thread.comments.map(({ author, body }, i) => (
                <div key={i} className="gh-inline-comment">
                  <strong>@{author}</strong>
                  <p className="gh-prose">{body || 'No comment text.'}</p>
                </div>
              ))}
            </div>
            <div className="gh-inline-actions">
              {link ? (
                <>
                  <a href={link} target="_blank" rel="noopener noreferrer">
                    Open thread <ExternalLink size={12} aria-hidden="true" />
                  </a>
                  <button
                    type="button"
                    className="btn"
                    aria-describedby={locationId}
                    disabled={!review || !knownHead}
                    onClick={() => review?.(thread.id)}
                  >
                    Review follow-up
                  </button>
                </>
              ) : (
                <span>Thread link unavailable</span>
              )}
            </div>
          </article>
        )
      })}
    </section>
  )
}
