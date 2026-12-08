import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Send, Star, Workflow, X } from 'lucide-react'
import { humanMessage } from '../../server/message-source.mjs'
import { messageSearch } from '../messageExchange'
import { useMessageStars } from '../messageStars'
import type { Message } from '../types'
import { ThreadMessages, type ReceiptList } from './ThreadMessages'
import { usePanel } from './context'
import './thread-mailbox.css'

type Props = ReceiptList & {
  worker: string
  canCompose: boolean
  searching: boolean
  closeSearch: () => void
}

function contact(worker: string, m: Message) {
  return humanMessage(m) ? 'you' : m.from === worker ? 'peer:' + m.to : m.from && 'peer:' + m.from
}

// Filter the complete thread before paging it. Keep old and archived contacts
// readable, but only offer directed drafts for an unambiguous current teammate.
export const ThreadMailbox = memo(function ThreadMailbox({
  worker,
  canCompose,
  searching,
  closeSearch,
  rows,
  peers,
  hold,
  escalations,
}: Props) {
  const { p, open } = usePanel()
  const [withId, choose] = useState('')
  const [onlyStars, setOnlyStars] = useState(false)
  const [query, edit] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const { matches } = useMessageStars()
  const term = searching ? query.trim().toLowerCase() : ''
  const choices = useMemo(() => {
    const seen = new Set(rows.map((m) => contact(worker, m)))
    return [
      ...(seen.has('you') ? [{ id: 'you', name: 'You' }] : []),
      ...peers.choices
        .filter((w) => w.id !== worker && seen.has('peer:' + w.id))
        .map((w) => ({ id: 'peer:' + w.id, name: w.name + (w.archived ? ' · Archived' : '') })),
    ]
  }, [worker, rows, peers])
  const missing = !!withId && !choices.some((c) => c.id === withId)
  const peer = !missing && withId.startsWith('peer:') ? peers.worker(withId.slice(5)) : undefined
  const canAddress =
    peer && !peer.archived && peer.provider !== 'claude' && !p.activityStale && !p.storageHold
  const target = canAddress ? peer.id : undefined
  const { visible, previews } = useMemo(() => {
    const previews = new Map<Message, string>()
    if (!withId && !onlyStars && !term) return { visible: rows, previews }
    const visible = missing
      ? []
      : rows.filter((m) => {
          if (withId && withId !== contact(worker, m)) return false
          if (onlyStars && !matches(p, m)) return false
          if (!term) return true
          const { preview } = messageSearch(m, {}, [term])
          if (preview) previews.set(m, preview)
          return (
            !!preview ||
            peers.sender(m).toLowerCase().includes(term) ||
            peers.name(m.to).toLowerCase().includes(term)
          )
        })
    return { visible, previews }
  }, [p, rows, worker, peers, matches, term, onlyStars, withId, missing])
  useLayoutEffect(() => {
    if (!searching) {
      edit('')
      return
    }
    input.current?.focus({ preventScroll: true })
    const body = input.current?.closest('.rd-body')
    if (body) body.scrollTop = 0
  }, [searching])
  function compose(rule = false) {
    if (!canCompose || (!!withId && !target) || (rule && !target)) return
    open({ kind: 'message', worker, ...(target && { source: target }), ...(rule && { tab: 'rule' }) })
  }
  const filterable = rows.length > 0 || !!withId || onlyStars
  return (
    <>
      {searching && (
        <div className="rd-inline rd-find rd-mail-find">
          <input
            type="search"
            ref={input}
            placeholder="Find in messages"
            aria-label="Find in messages"
            aria-description="Search this agent’s messages, results, files and teammates. Enter moves to the first match."
            value={query}
            maxLength={4096}
            autoComplete="off"
            onChange={(e) => edit(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'ArrowDown')) return
              e.preventDefault()
              if (!e.repeat)
                e.currentTarget
                  .closest('.rd-body')
                  ?.querySelector<HTMLButtonElement>('[data-thread-receipt]')
                  ?.focus()
            }}
          />
          <span className="rd-muted" role="status">
            {visible.length} / {rows.length}
          </span>
          <button type="button" className="rd-icon" aria-label="Close message search" onClick={closeSearch}>
            <X size={15} />
          </button>
        </div>
      )}
      {(filterable || canCompose) && (
        <div className="rd-inline rd-mail-tools">
          {canCompose && (
            <button
              type="button"
              className="rd-btn"
              title={target ? 'From ' + peers.name(worker) + ' to ' + peers.name(target) : undefined}
              disabled={!!withId && !target}
              onClick={() => compose()}
            >
              <Send size={14} aria-hidden />
              {target ? 'Message' : 'New message'}
            </button>
          )}
          {filterable && (
            <>
              <select
                aria-label="Filter thread by teammate"
                value={withId}
                onChange={(e) => choose(e.currentTarget.value)}
              >
                <option value="">Everyone</option>
                {missing && (
                  <option value={withId} disabled>
                    Unavailable
                  </option>
                )}
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {canCompose && target && (
                <button
                  type="button"
                  className="rd-icon rd-mail-rule"
                  aria-label={'Completion rule from ' + peers.name(worker) + ' to ' + peers.name(target)}
                  title={'Completion rule from ' + peers.name(worker) + ' to ' + peers.name(target)}
                  onClick={() => compose(true)}
                >
                  <Workflow size={16} aria-hidden />
                  <span>Rule</span>
                </button>
              )}
              <button
                type="button"
                className="rd-icon"
                aria-label="Starred messages"
                title="Starred messages"
                aria-pressed={onlyStars}
                onClick={() => setOnlyStars(!onlyStars)}
              >
                <Star size={15} aria-hidden fill={onlyStars ? 'currentColor' : 'none'} />
              </button>
            </>
          )}
        </div>
      )}
      <ThreadMessages
        key={JSON.stringify([withId, onlyStars])}
        rows={visible}
        peers={peers}
        hold={hold}
        escalations={escalations}
        previews={previews}
        starred={matches}
        empty={
          missing
            ? 'This contact is unavailable. Choose another contact or Everyone.'
            : onlyStars
              ? 'No starred messages match. Star a message in its receipt.'
              : withId || term
                ? 'No matching messages.'
                : undefined
        }
      />
    </>
  )
})
