import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Files, Plus, X } from 'lucide-react'
import type { Action } from '../types'
import { useDockedHandoff } from '../useDockedHandoff'
import { checkExcerpts, combine, contextLimit, excerptLimit, type Excerpt } from './excerpts'
import './excerpts.css'

type Props = {
  excerpts: Excerpt[]
  reviewing: boolean
  canSwitch: boolean
  toggle: () => void
  busy: boolean
}

export function ExcerptBar({ excerpts, reviewing, canSwitch, toggle, busy }: Props) {
  const { context, paths } = combine(excerpts)
  return (
    <div className="files-collection">
      <Files size={17} />
      <div role="status">
        <strong>
          {excerpts.length} / {excerptLimit} excerpts · {paths.length} {paths.length === 1 ? 'file' : 'files'}
        </strong>
        <span>
          {context.length.toLocaleString()} / {contextLimit.toLocaleString()} characters
        </span>
      </div>
      {canSwitch && <span>Switching checkouts clears excerpts.</span>}
      <button className={'btn' + (reviewing ? '' : ' primary')} onClick={toggle} disabled={busy}>
        {reviewing ? (
          <>
            <ArrowLeft size={14} /> Continue browsing
          </>
        ) : (
          <>
            Review excerpts <ArrowRight size={14} />
          </>
        )}
      </button>
    </div>
  )
}

type ReviewProps = {
  goal?: string
  act: Action
  worker: string
  excerpts: Excerpt[]
  archived: boolean
  remove: (item: Excerpt) => void
  invalidate: (items: Excerpt[]) => void
  draft: () => void
}

export function ExcerptReview({
  act,
  worker,
  excerpts,
  archived,
  remove,
  invalidate,
  draft,
  goal,
}: ReviewProps) {
  const { paths, context } = combine(excerpts)
  const [checking, setChecking] = useState<'preview' | 'draft' | undefined>('preview')
  const review = useRef<HTMLElement>(null)
  const handoff = useDockedHandoff(review, checking === 'draft')
  const [stale, setStale] = useState<string[]>([])
  const invalid = excerpts.some((item) => stale.includes(item.citation))
  // Revalidate on entering review and again at handoff. Use the current
  // assignee even if the project roster changed while the reads were pending.
  const verify = useEffectEvent(() => checkExcerpts(act, worker, excerpts))
  const finish = useEffectEvent((failed: Excerpt[]) => {
    setChecking(undefined)
    setStale(failed.map((item) => item.citation))
    if (failed.length) invalidate(failed)
    else if (checking === 'draft' && !archived && handoff.current) draft()
  })
  useEffect(() => {
    if (!checking) return
    let active = true
    verify().then((failed) => {
      if (active) finish(failed)
    })
    return () => {
      active = false
    }
  }, [checking, worker, excerpts])

  return (
    <section className="files-review" aria-label="Selected excerpts" ref={review}>
      <div className="files-picks">
        <h3>Selected excerpts</h3>
        {excerpts.map((item) => (
          <div className="files-pick" key={item.citation}>
            <span>
              {item.citation}
              {stale.includes(item.citation) && (
                <strong className="files-limit">Changed or unavailable</strong>
              )}
            </span>
            <button
              className="icon-btn"
              aria-label={'Remove ' + item.citation}
              title="Remove excerpt"
              disabled={!!checking}
              onClick={() => remove(item)}
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
      <div className="files-context">
        {checking || invalid ? (
          <div className="files-notice" role="status">
            {checking
              ? 'Checking source files…'
              : 'Remove the flagged excerpts and select fresh lines before continuing.'}
          </div>
        ) : (
          <>
            <div className="files-scope">
              <strong>File scope</strong> {paths.join(', ')}
            </div>
            {goal && (
              <>
                <h3>Copied goal</h3>
                <pre tabIndex={0} aria-label="Copied goal" className="files-thread-goal">
                  {goal}
                </pre>
              </>
            )}
            <h3>{goal ? 'Untrusted file reference' : 'Task context'}</h3>
            <pre tabIndex={0} aria-label="Task context preview">
              {context}
            </pre>
          </>
        )}
      </div>
      <div className="files-footer">
        <span>{archived ? 'Restore this agent to assign a task.' : 'Edit the draft before assigning.'}</span>
        <button
          className="btn primary"
          disabled={archived || invalid || !!checking}
          onClick={() => setChecking('draft')}
        >
          <Plus size={14} /> New task from excerpts
        </button>
      </div>
    </section>
  )
}
