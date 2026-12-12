import type { Project } from '../types'
import type { ProgressRow, UsageSnapshot } from './Usage'
import type { Limits } from './Limits'
import { budgetProgress } from './progress.mjs'

type Wait = UsageSnapshot['waits'][number] & { workspace?: boolean }
type Props = { p: Project; usage: UsageSnapshot; next: Limits; current: ProgressRow[] }
const reached = (used: number, cap: number) => cap > 0 && used >= cap

// The ledger already includes delegated work. Compare each root once, but
// check each waiting delivery separately: a turn hold can mask a peer hold.
function effects({ p, usage, next, current }: Props, name: (id: string) => string) {
  const messages = new Map(p.messages.map((m) => [m.id, m]))
  const waiting = new Map<string, Wait[]>()
  for (const wait of usage.waits) {
    const key = wait.workRoot ?? wait.root
    const group = waiting.get(key) ?? []
    group.push(wait)
    waiting.set(key, group)
  }
  const visible = new Set(current.filter((r) => r.highlight).map((r) => r.root.root))
  const projected = budgetProgress(p, { ...usage, limits: next })
  return projected.flatMap(({ root, task, message, owner, highlight, ceiling }) => {
    const waits = waiting.get(root.root) ?? []
    if (!highlight && !visible.has(root.root) && !waits.length) return []
    const full = reached(root.turns, next.turns)
    const peerFull = reached(root.peer, next.peer)
    const changes = waits.map((wait) => {
      const worker = name(wait.worker)
      const delivery = wait.message && messages.get(wait.message)
      if (wait.kind === 'mission') return worker + ' · Mission hold stays'
      if (wait.kind === 'ceiling') return worker + ' · Assignment ceiling still applies'
      if (full) return worker + ' · Held by turn limit'
      if (peerFull) {
        if (wait.message && !delivery) return worker + ' · Peer status unknown'
        if (wait.kind === 'peer' || (delivery && delivery.from && !delivery.createdByUser))
          return worker + ' · Held by peer limit'
      }
      if (wait.kind === 'capacity') return worker + ' · Waiting for capacity now'
      return worker + ' · Eligible by budget'
    })
    if (!waits.length && ceiling && reached(root.total, ceiling))
      changes.push('Assignment ceiling still applies')
    else if (!waits.length)
      changes.push(
        full ? 'Next turn would be held' : peerFull ? 'Only peer turns would be held' : 'No turn hold',
      )
    return [
      {
        key: root.root,
        title: task?.title || message?.text || root.root,
        owner: owner && name(owner.id),
        counts:
          root.turns.toLocaleString() +
          (root.turns === 1 ? ' turn' : ' turns') +
          ' (' +
          root.peer.toLocaleString() +
          ' peer)',
        changes,
      },
    ]
  })
}

export function LimitsImpact(props: Props) {
  const { p, usage, next } = props
  const workers = new Map(p.workers.map((w) => [w.id, w]))
  const name = (id: string) => {
    const label = workers.get(id)?.name
    if (!label) return id
    return p.workers.some((w) => w.id !== id && w.name === label) ? label + ' (' + id + ')' : label
  }
  const connecting = usage.workers
    .filter((w) => {
      const run = workers.get(w.worker)?.run
      return !p.demo && w.startedAt == null && run?.key && !run.turn
    })
    .map((w) => name(w.worker))
  const slots = usage.workers.filter((w) => w.active).length
  const changingSlots = next.concurrent !== usage.limits.concurrent
  const rows =
    next.turns !== usage.limits.turns || next.peer !== usage.limits.peer ? effects(props, name) : []
  const waiters =
    changingSlots && usage.limits.concurrent && slots >= usage.limits.concurrent
      ? usage.waits.filter((w: Wait) => w.kind === 'capacity' && !w.workspace).map((w) => name(w.worker))
      : []
  const list = rows.map((row) => (
    <li key={row.key}>
      <strong title={row.title}>{row.title}</strong>
      <p>
        {row.owner && 'Root owner ' + row.owner + ' · '}
        {row.counts}
      </p>
      {row.changes.map((change, i) => (
        <span key={i}>{change}</span>
      ))}
    </li>
  ))
  return (
    <section className="limit-impact" aria-label="Estimated effect">
      <h4>Estimated effect</h4>
      {changingSlots && (
        <p>
          {slots} {slots === 1 ? 'slot' : 'slots'} in use, including reservations.{' '}
          {next.concurrent === 0
            ? 'No project slot cap.'
            : slots >= next.concurrent
              ? 'No free slots at current occupancy.'
              : 'Free with this limit · ' + (next.concurrent - slots)}
        </p>
      )}
      {waiters.length > 0 && <p>Waiting for slots now · {waiters.join(', ')}</p>}
      {connecting.length > 0 && (
        <p>Connecting · {connecting.join(', ')}. Limits are checked again before dispatch.</p>
      )}
      {list.length > 0 && <ul>{list.slice(0, 3)}</ul>}
      {list.length > 3 && (
        <details>
          <summary>
            {list.length - 3} more {list.length === 4 ? 'budget' : 'budgets'}
          </summary>
          <ul>{list.slice(3)}</ul>
        </details>
      )}
      <p>
        {p.paused ? 'This project is paused.' : 'Eligible work may start on save.'} Shared budgets, slots and
        mission limits still apply.
      </p>
    </section>
  )
}
