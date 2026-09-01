import { HeldRetries } from './HeldRetries'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { CheckCircle2, Clock3, PauseCircle } from 'lucide-react'
import type { DetailProps } from '../types'
import { ProgressItem } from './BudgetProgress'
import { MissionHold } from './MissionBudgets'
import { AssignmentCeilings } from './AssignmentCeilings'
import type { ProgressRow, UsageSnapshot } from './Usage'

type Wait = UsageSnapshot['waits'][number]
type Props = Pick<DetailProps, 'p' | 'open' | 'act'> & {
  usage: UsageSnapshot
  rows: ProgressRow[]
  target?: string
}

export default function Waits({ p, open, usage, act, rows, target }: Props) {
  const [renewing, setRenewing] = useState<string>()
  const [editing, edit] = useState<string>()
  const [error, setError] = useState('')
  const help = useId()
  const holds = new Map<string, Wait[]>()
  const capacity: Wait[] = []
  for (const wait of usage.waits) {
    if (wait.kind === 'capacity') capacity.push(wait)
    else holds.set(wait.root, [...(holds.get(wait.root) ?? []), wait])
  }
  const names = (waits: Wait[]) =>
    [...new Set(waits.map((wait) => wait.worker))]
      .map((id) => p.workers.find((w) => w.id === id)?.name ?? 'Unknown agent')
      .join(', ')
  const reasons = (waits: Wait[]) => [...new Set(waits.map((wait) => wait.reason))].join(' ')
  const missions = new Map(usage.missions?.map((mission) => ['mission:' + mission.id, mission]))
  const holdReason = (waits: Wait[]) => {
    if (waits[0].kind === 'ceiling') return 'Assignment ceiling reached. Renewal cannot clear this hold.'
    if (waits[0].kind === 'peer') return 'Peer turn limit reached'
    if (waits[0].kind === 'turns') return 'Turn limit reached'
    return reasons(waits)
  }
  const hasRootHold = usage.waits.some((wait) => wait.kind === 'turns' || wait.kind === 'peer')

  // Direct links can outlive a decision. Follow its replacement only when
  // the focused row disappeared, never while the user edits a different control.
  const anchor = useRef<HTMLDivElement>(null)
  const previous = useRef<string>(undefined)
  const resolved = !!target && !holds.has(target)
  const source = resolved ? rows.find((row) => row.root.root === target) : undefined
  const targetMission = target ? missions.get(target) : undefined
  const pendingMission = resolved ? undefined : targetMission
  const title = targetMission?.goal ?? source?.task?.title ?? source?.message?.text
  useLayoutEffect(() => {
    const entered = previous.current !== target
    previous.current = target
    if (!target || (!entered && document.activeElement !== document.body)) return
    anchor.current?.focus({ preventScroll: true })
    anchor.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [target, resolved, pendingMission?.total, pendingMission?.turnLimit])

  async function renew({ root, total }: ProgressRow['root']) {
    setRenewing(root)
    setError('')
    try {
      await act('usageRenew', { root, total })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not renew budget.')
    } finally {
      setRenewing(undefined)
    }
  }

  return (
    <>
      {resolved && (
        <div role="status" className="usage-resolved" ref={anchor} tabIndex={-1}>
          <CheckCircle2 size={16} />
          <span>
            {title ? (
              <>
                No budget decision is pending for <strong>“{title}”</strong>.
              </>
            ) : (
              'This budget no longer needs a decision.'
            )}
          </span>
        </div>
      )}
      {holds.size > 0 && (
        <section className="usage-holds">
          <h3 className="inline">
            <PauseCircle size={16} />
            Budget decision needed
          </h3>
          <p id={help}>
            {hasRootHold &&
              'Raise a project limit or renew one budget. Renewal resets only that budget’s turn and peer counts. '}
            {p.paused ? 'Work stays queued until you resume.' : 'Queued work can start immediately.'}
          </p>
          {[...holds].map(([key, waits]) => {
            const mission = missions.get(key)
            const row = waits[0].kind === 'mission' ? undefined : rows.find((x) => x.root.root === key)
            const title = mission?.goal ?? row?.task?.title ?? row?.message?.text ?? names(waits)
            const selected = target === key
            const ceiling = waits[0].kind === 'ceiling'
            return (
              <div
                className="usage-hold"
                key={key}
                role="group"
                aria-label={'Budget decision for ' + title}
                ref={selected ? anchor : undefined}
                tabIndex={selected ? -1 : undefined}
                data-selected={selected}
              >
                <div>
                  {mission ? (
                    <MissionHold mission={mission} waits={waits} p={p} open={open} act={act} />
                  ) : (
                    <>
                      {row && <ProgressItem row={row} limits={usage.limits} open={open} />}
                      <p>
                        {names(waits)} · {holdReason(waits)}
                      </p>
                    </>
                  )}
                  <HeldRetries waits={waits} p={p} open={open} act={act} />
                </div>
                {ceiling ? (
                  <button
                    key="ceiling"
                    type="button"
                    className="btn"
                    aria-describedby={help}
                    disabled={!!editing}
                    onClick={() => edit(key)}
                  >
                    Change ceiling
                  </button>
                ) : (
                  row && (
                    <button
                      type="button"
                      className="btn"
                      aria-describedby={help}
                      disabled={!!renewing}
                      onClick={() => renew(row.root)}
                    >
                      {renewing === key ? 'Renewing…' : 'Renew budget'}
                    </button>
                  )
                )}
              </div>
            )
          })}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {capacity.length > 0 && (
        <div className="usage-capacity">
          <Clock3 size={15} />
          <p>
            <strong>Waiting for capacity</strong> · {names(capacity)}. {reasons(capacity)} Relay retries
            automatically{p.paused && ' after you resume the queue'}.
          </p>
        </div>
      )}
      <AssignmentCeilings p={p} usage={usage} act={act} editing={editing} edit={edit} />
    </>
  )
}
