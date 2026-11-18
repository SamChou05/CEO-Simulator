import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, ExternalLink, Eye, Search } from 'lucide-react'
import { githubRef } from '../../server/github/ref.mjs'
import type { DetailProps, GitHubRef } from '../types'
import { elapsed } from '../model'
import { matches, prFilters, stateOf, label, type Item, type List } from './model'
import { Heading, ItemIcon, Notice, Signal, useRead } from './Shared'
import { ItemDetail } from './ItemDetail'
import { originFailure } from './readDetail'
import { noteOrigin } from './watchStore'
import { useWatches, type Target } from './useWatches'
import { TrackingButton, WatchList } from './Tracking'
import type { Watch } from './watch'
import './github.css'

const kinds = { all: 'All', issue: 'Issues', pr: 'Pull requests' } as const
type Kind = keyof typeof kinds
export type GitHubProps = DetailProps & { onOpenTask?: (taskId: string) => void }

function Row({
  item,
  watch,
  choose,
}: {
  item: Item
  watch?: Watch
  choose: (button: HTMLButtonElement) => void
}) {
  const state = stateOf(item)
  const pr = item.kind === 'pr'
  const blocked = item.state === 'OPEN' && (item.mergeState === 'DIRTY' || item.mergeState === 'BEHIND')
  return (
    <button className="gh-row" onClick={(e) => choose(e.currentTarget)}>
      <ItemIcon item={item} />
      <span className="gh-name">
        <strong title={item.title}>{item.title}</strong>
        <span className="gh-by">
          #{item.number}
          {watch && (
            <b className={watch.current ? 'gh-watched gh-waiting' : 'gh-watched'}>
              <Eye size={12} aria-label="Tracking enabled" /> {watch.current && 'Changed'}
            </b>
          )}
          {state !== 'OPEN' && <b className={'gh-' + state.toLowerCase()}>{label(state)}</b>}
          {blocked && <Signal state={item.mergeState} />}
          <span>@{item.author}</span>
          {!!item.labels.length && <span className="gh-labels">{item.labels.join(' · ')}</span>}
        </span>
      </span>
      {pr && (
        <span className="gh-signals">
          <Signal state={item.checksState} fallback="No status" />
          <Signal state={item.reviewDecision} fallback="No decision" />
        </span>
      )}
      <time dateTime={item.updatedAt} title={new Date(item.updatedAt).toLocaleString()}>
        {elapsed(Date.parse(item.updatedAt))}
      </time>
      <ChevronRight size={15} />
    </button>
  )
}

function Tracker(props: GitHubProps) {
  const { act, p, close } = props
  const [state, setState] = useState('open')
  const [kind, setKind] = useState<Kind>('all')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<Target>()
  const [tracked, setTracked] = useState(false)
  const previous = useRef<HTMLButtonElement>(null)
  // Restore focus when React reveals the list. Waiting for the next frame
  // can steal focus from a search edit that has already started.
  useLayoutEffect(() => {
    if (!selected) {
      previous.current?.focus({ preventScroll: true })
      previous.current = null
    }
  }, [selected])
  const { value, error, busy, at, reload } = useRead<List>(() => act('githubList', { state }))
  const tracking = useWatches(p.id, value?.repo, value?.items, busy)
  useLayoutEffect(() => {
    if (originFailure(error)) noteOrigin(p.id, null)
  }, [error, p.id])
  // A detail read may have refreshed a tracked item since the list loaded.
  const items = (value?.items || [])
    .map<Item>((item) => {
      const watch = tracking.find(item)
      if (!watch) return item
      const { state, mergeState, checksState, reviewDecision } = watch.current ?? watch.baseline
      return {
        ...item,
        state: state === 'DRAFT' ? 'OPEN' : state,
        draft: state === 'DRAFT',
        mergeState,
        checksState,
        reviewDecision,
      }
    })
    .filter((item) => (item.state === 'OPEN') === (state === 'open'))
  const byKind = (key: Kind) => items.filter((item) => key === 'all' || item.kind === key)
  const shown = byKind(kind).filter((item) => matches(item, query) && (!filter || prFilters[filter](item)))
  const repo = value?.repo || p.name
  function choose({ kind, number }: Target, button: HTMLButtonElement) {
    previous.current = button
    setSelected({ kind, number })
  }
  function clear() {
    setQuery('')
    setFilter('')
    setKind('all')
  }
  return (
    <>
      <div className="gh-list" hidden={!!selected}>
        <Heading repo={repo} close={close} reload={reload} busy={busy}>
          {value && (
            <TrackingButton tracking={tracking} active={tracked} toggle={() => setTracked(!tracked)} />
          )}
        </Heading>
        {tracked &&
          value &&
          p.trackedRepairs
            ?.filter((r) => !r.task && r.repo.toLowerCase() === value.repo.toLowerCase())
            .map((r) => (
              <button
                key={r.id}
                className="btn"
                type="button"
                onClick={(e) => choose({ kind: 'pr', number: r.number }, e.currentTarget)}
              >
                Review saved repair · #{r.number} · {r.oid.slice(0, 8)}
              </button>
            ))}
        {tracked && value && (
          <WatchList
            key={tracking.key}
            act={act}
            repo={value.repo}
            active={!selected && props.foreground !== false}
            tracking={tracking}
            workers={p.workers}
            items={items}
            choose={choose}
          />
        )}
        <div className="gh-list" hidden={tracked && !!value}>
          <div className="gh-filters">
            <div className="seg" role="group" aria-label="Item type">
              {(Object.keys(kinds) as Kind[]).map((key) => (
                <button
                  key={key}
                  className={kind === key ? 'chosen' : ''}
                  aria-pressed={kind === key}
                  onClick={() => {
                    setKind(key)
                    setFilter('')
                  }}
                >
                  {kinds[key]}
                  {value && <span>{byKind(key).length}</span>}
                </button>
              ))}
            </div>
            <select
              aria-label="GitHub state"
              value={state}
              onChange={(e) => {
                setState(e.target.value)
                setFilter('')
                reload()
              }}
            >
              <option value="open">Open</option>
              <option value="closed">Closed &amp; merged</option>
            </select>
            <label className="gh-search">
              <Search size={15} />
              <input
                type="search"
                aria-label="Search GitHub items"
                placeholder="Title, #, author, label or branch"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            {kind === 'pr' && (
              <select
                aria-label="Pull request status"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="">All PR statuses</option>
                {Object.keys(prFilters).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            )}
          </div>
          {busy ? (
            <Notice title="Reading GitHub…" loading />
          ) : error ? (
            <Notice title="Couldn’t load GitHub" message={error} retry={reload} />
          ) : !items.length ? (
            <Notice
              title={
                state === 'open' ? 'No open issues or pull requests' : 'No closed issues or pull requests'
              }
              message="Switch the state filter or refresh to check for updates."
            />
          ) : !shown.length ? (
            <div className="gh-empty">
              <Notice
                title="No matching items"
                message="Try another title, number, author, label or branch."
              />
              <button className="btn" onClick={clear}>
                Clear filters
              </button>
            </div>
          ) : (
            <div className="gh-scroll">
              <div className="gh-columns">
                <span>{kind === 'all' ? 'Issues & pull requests' : kinds[kind]}</span>
                {kind !== 'issue' && (
                  <span className="gh-signals">
                    <span>Checks</span>
                    <span>Review</span>
                  </span>
                )}
                <span>Updated</span>
              </div>
              {shown.map((item) => (
                <Row
                  key={item.number}
                  item={item}
                  watch={tracking.find(item)}
                  choose={(el) => choose(item, el)}
                />
              ))}
            </div>
          )}
          {value && (
            <div className="gh-foot">
              <span role="status">
                {shown.length} of {items.length} shown
              </span>
              {value.truncated && (
                <a
                  href={
                    'https://github.com/' + repo + (kind === 'pr' ? '/pulls' : '/issues') + '?q=is%3A' + state
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Recent items only · View on GitHub <ExternalLink size={12} />
                </a>
              )}
              <span>Fetched {at?.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span>
            </div>
          )}
        </div>
      </div>
      {selected && (
        <ItemDetail
          {...props}
          tracking={tracking}
          repo={repo}
          selected={selected}
          back={() => setSelected(undefined)}
        />
      )}
    </>
  )
}

// A task may point outside the open results, including to an older or closed
// item. The detail reader verifies the expected origin before querying gh.
function LinkedItem({ target, ...props }: GitHubProps & { target: GitHubRef }) {
  const tracking = useWatches(props.p.id, target.repo)
  return <ItemDetail {...props} tracking={tracking} repo={target.repo} selected={target} back={props.close} />
}

function savedTarget(value: GitHubRef | undefined): GitHubRef | null | undefined {
  try {
    return githubRef(value)
  } catch {
    return null
  }
}

export default function GitHub(props: GitHubProps) {
  const { p, close } = props
  const target = savedTarget(props.panel.github)
  return (
    <section className="gh-view">
      {p.demo || !p.cwd ? (
        <>
          <Heading repo={p.name} close={close} />
          <Notice
            title={p.demo ? 'GitHub is off in the demo' : 'No local checkout'}
            message="Open a local repository with a GitHub.com origin to see issues and pull requests."
          />
        </>
      ) : target === null ? (
        <>
          <Heading repo={p.name} close={close} />
          <Notice
            title="Invalid GitHub link"
            message="Return to the task and check its source. No repository was queried."
          />
        </>
      ) : target ? (
        <LinkedItem key={JSON.stringify([p.id, target])} {...props} target={target} />
      ) : (
        <Tracker key={p.id} {...props} />
      )}
    </section>
  )
}
