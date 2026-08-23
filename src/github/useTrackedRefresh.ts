import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { Action } from '../types'
import type { Detail, Item } from './model'
import { readDetail } from './readDetail'
import type { Tracking } from './useWatches'
import type { Watch } from './watch'

const limit = 4
const notices = {
  origin: 'Repository or item changed. Use Refresh from GitHub to check the origin.',
  limited: 'Rate limit reached. Wait before refreshing again.',
  cancelled: 'Cancelled',
}
type Outcome = 'checked' | 'partial' | 'failed' | 'skipped'
type Batch = {
  queue: Watch[]
  total: number
  results: Record<number, Outcome>
  notice?: keyof typeof notices
}

function stopReason(error: unknown): Batch['notice'] {
  const message = error instanceof Error ? error.message : ''
  const stale =
    /origin changed|repository changed|different repository|github\.com origin|local git checkout/i
  if (stale.test(message)) return 'origin'
  if (/rate limit/i.test(message)) return 'limited'
}

export function useTrackedRefresh(
  tracking: Tracking,
  items: Item[],
  repo: string,
  act: Action,
  active: boolean,
) {
  const [batch, setBatch] = useState<Batch>({ queue: [], total: 0, results: {} })
  const { queue, total, results, notice } = batch
  const next = queue[0]
  const remaining = tracking.records.filter((row) => !results[row.number])
  const stale = notice === 'origin'
  const more = !stale && remaining.length > 0 && Object.keys(results).length > 0

  function start() {
    const listed = new Set(items.map((item) => item.number))
    const plan = [...(more ? remaining : tracking.records)]
      .sort((a, b) => Number(listed.has(a.number)) - Number(listed.has(b.number)))
      .slice(0, limit)
    setBatch({ queue: plan, total: plan.length, results: more ? results : {} })
  }
  function cancel() {
    setBatch((prior) => ({ ...prior, queue: [], notice: 'cancelled' }))
  }

  // A watch can be removed and re-added with identical metadata while gh reads.
  // Invalidate the old queue entry even after the new watch appears.
  const retired = useRef(new WeakSet<Watch>())
  useLayoutEffect(() => {
    for (const row of queue) if (!tracking.find(row)) retired.current.add(row)
  }, [queue, tracking.records])
  const currentWatch = (row: Watch) => !retired.current.has(row) && tracking.unchanged(row)

  // Re-read the current watch before both issuing and applying each request.
  // A storage update or a new Relay snapshot must never restart the request.
  const read = useEffectEvent((row: Watch) =>
    currentWatch(row) ? readDetail(act, { repo, kind: row.kind, number: row.number }) : undefined,
  )
  const finish = useEffectEvent((row: Watch, item?: Detail, error?: unknown) => {
    const stop = stopReason(error)
    let result: Outcome = error ? 'failed' : 'skipped'
    if (item && currentWatch(row)) {
      // A clipped list of jobs or reviews cannot replace a complete fingerprint.
      const signals = item.truncated ? { ...item, checks: undefined, reviews: undefined } : item
      if (tracking.observe([signals])) result = item.truncated || item.threadsPartial ? 'partial' : 'checked'
    }
    setBatch({
      total,
      queue: stop ? [] : queue.slice(1),
      results: { ...results, [row.number]: result },
      notice: stop,
    })
  })
  useLayoutEffect(() => {
    if (!next) return
    if (!active) {
      cancel()
      return
    }
    let current = true
    queueMicrotask(async () => {
      if (!current) return
      try {
        const response = await read(next)
        if (current) finish(next, response?.item)
      } catch (error) {
        if (current) finish(next, undefined, error)
      }
    })
    // The existing reader cannot abort gh. Discard its result and issue no more reads.
    return () => {
      current = false
    }
  }, [next, active, repo])

  const outcomes = Object.values(results)
  const partial = outcomes.filter((value) => value === 'partial').length
  const checked = partial + outcomes.filter((value) => value === 'checked').length
  const failed = outcomes.filter((value) => value === 'failed').length
  const skipped = outcomes.length - checked - failed
  const status = next
    ? `Checking #${next.number} · ${total - queue.length + 1} of ${total}`
    : [
        notice && notices[notice],
        outcomes.length > 0 && checked + ' checked' + (partial ? ` (${partial} partial)` : ''),
        failed > 0 && failed + ' failed to load',
        skipped > 0 && skipped + ' skipped',
        more && remaining.length + ' remaining',
      ]
        .filter(Boolean)
        .join(' · ')
  return {
    status,
    results,
    label: next ? 'Cancel refresh' : more ? 'Refresh next' : 'Refresh tracked',
    click: next ? cancel : start,
    running: !!next,
    stale,
    limit,
  }
}
