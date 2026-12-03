import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, History } from 'lucide-react'
import { displayId, unique } from '../records'
import { earlierVersion, ruleUpdates, updateStatuses } from '../ruleUpdates'
import type { CompletionRule, Message } from '../types'
import { usePanel } from './context'
import { date } from './format'
import { receiptTasks } from './receiptTasks'
import './rule-history.css'

const pageSize = 5

export function RuleHistory({ rule, changedAccounts }: { rule: CompletionRule; changedAccounts: boolean }) {
  const { p, snapshot, busy, foreground, open } = usePanel()
  const { rows, skip } = useMemo(() => ruleUpdates(p)(rule) ?? { rows: [], skip: undefined }, [p, rule])
  const status = useMemo(() => updateStatuses(p, snapshot), [p, snapshot])
  const [anchor, setAnchor] = useState<string>()
  const firstRow = useRef<HTMLButtonElement>(null)
  const paging = useRef(false)
  function goTo(index: number) {
    paging.current = true
    setAnchor(rows[index].message.id)
  }
  useLayoutEffect(() => {
    if (paging.current) firstRow.current?.focus()
    paging.current = false
  }, [anchor])
  const latest = rows[0]?.message
  if ((!latest && !skip) || (snapshot && unique(snapshot.projects, p.id) !== p)) return null
  const expanded = !!anchor && rows.length > 1
  // Keep the page fixed as new receipts arrive, including while looking at
  // a child panel. Back restores focus on the exact update.
  const first = expanded
    ? Math.max(
        0,
        rows.findIndex((r) => r.message.id === anchor),
      )
    : 0
  const page = expanded ? rows.slice(first, first + pageSize) : []
  const short = displayId(page.map(({ message }) => message.id))
  function inspect(m: Message) {
    if (!busy && foreground !== false && unique(p.messages, m.id) === m)
      open({ kind: 'message', id: m.id, returnToRule: true })
  }
  return (
    <>
      {skip && (
        <div role="note" aria-label="Recent skipped update">
          <span className="rd-muted">
            <strong>Update skipped</strong> · {date(skip.at)}
            {skip.earlier && ' · Earlier version'}
          </span>
          <bdi className="rd-ellipsis" title={skip.task.title}>
            “{skip.task.title}”
          </bdi>
          {skip.reason}
        </div>
      )}
      {latest && (
        <div className="rd-inline rd-wrap rule-history-actions">
          <button type="button" className="rd-link" disabled={busy} onClick={() => inspect(latest)}>
            Latest update · {status(latest)} · {date(latest.at)}
            <ChevronRight size={14} />
          </button>
          {rows.length > 1 && (
            <button
              type="button"
              className="rd-link"
              disabled={busy}
              aria-expanded={expanded}
              onClick={() => setAnchor(expanded ? undefined : latest.id)}
            >
              <History size={14} /> History · {rows.length}
            </button>
          )}
        </div>
      )}
      {changedAccounts && (
        <span className="rd-muted">
          Original accounts · <bdi>{rule.fromAccount}</bdi> → <bdi>{rule.toAccount}</bdi>
        </span>
      )}
      {expanded && (
        <section aria-label="Rule update history" className="rule-history">
          {rule.origin && <p className="rd-muted">Earlier versions are marked when settings differ.</p>}
          {page.map(({ message: m, origin }, index) => {
            const task = receiptTasks(p, m, { origin }).origin
            const title = task?.title || 'Source task unavailable'
            const previous = earlierVersion(rule, m, task)
            const showId = !task || page.some((row) => row.message !== m && row.origin?.title === title)
            return (
              <button
                type="button"
                className="rule-history-row"
                ref={index === 0 ? firstRow : undefined}
                key={m.id}
                disabled={busy}
                onClick={() => inspect(m)}
                title={title + ' · ' + new Date(m.at).toLocaleString() + ' · ' + m.id}
              >
                <span className="rd-fill">
                  <bdi className="rd-ellipsis">{title}</bdi>
                  <span className="rd-muted">
                    <strong>{status(m)}</strong> · {date(m.at)}
                    {previous && ' · Earlier version'}
                    {!!m.separateDeliveryAt && ' · Separate turn requested'}
                    {showId && (
                      <>
                        {' '}
                        · <bdi>{short(m.id)}</bdi>
                      </>
                    )}
                  </span>
                </span>
                <ChevronRight size={14} />
              </button>
            )
          })}
          {(first > 0 || rows.length > pageSize) && (
            <div className="rd-inline rd-space">
              <button
                type="button"
                className="rd-link"
                disabled={!first}
                onClick={() => goTo(Math.max(0, first - pageSize))}
              >
                Newer
              </button>
              <span role="status" className="rd-muted">
                {first + 1}–{first + page.length} of {rows.length}
              </span>
              <button
                type="button"
                className="rd-link"
                disabled={first + page.length >= rows.length}
                onClick={() => goTo(first + pageSize)}
              >
                Older
              </button>
            </div>
          )}
        </section>
      )}
    </>
  )
}
