import { Target } from 'lucide-react'
import { missionChoices } from '../missions/missionChoices'
import type { Mission } from '../missions/plan'
import type { DetailProps } from '../types'
import type { UsageSnapshot } from './Usage'

// Number repeated names across the full project before filtering or ranking.
// Reuse the same names for budget decisions without changing the stored goals.
export function projectRuns(missions: Mission[] = []) {
  const byId = new Map(
    missionChoices(missions).map(({ mission, name, label }) => [
      mission.id,
      { mission, name: label === name ? mission.goal || name : name },
    ]),
  )
  return { byId, missions }
}
type Runs = ReturnType<typeof projectRuns>

function sources({ byId, missions: records }: Runs, roots: UsageSnapshot['roots']) {
  // The ledger has already charged retries, delegates and replies to their
  // originating root. Peer and current-budget counts are subsets of total.
  const owners = new Map<string, string | null>()
  for (const { id, steps } of records) {
    // A duplicate run ID or a root shared across runs cannot be attributed.
    const owner = byId.has(id) ? id : null
    for (const step of steps) {
      const root = 'task:' + step.task
      owners.set(root, owners.has(root) && owners.get(root) !== owner ? null : owner)
    }
  }

  const lifetime = new Map<string, number | null>()
  for (const { root, total } of roots) {
    const conflict = lifetime.has(root) && lifetime.get(root) !== total
    lifetime.set(root, conflict || !Number.isSafeInteger(total) || total < 0 ? null : total)
  }
  let missions = 0,
    tasks = 0,
    messages = 0
  const totals = new Map<string, number>()
  for (const [root, total] of lifetime) {
    if (!total) continue
    const id = owners.get(root)
    if (id === null) continue
    if (id) {
      totals.set(id, (totals.get(id) ?? 0) + total)
      missions += total
    } else if (root.startsWith('task:')) tasks += total
    else if (root.startsWith('message:')) messages += total
  }
  const ranked = [...totals].sort((a, b) => b[1] - a[1])
  return { missions, tasks, messages, ranked }
}

type Props = Pick<DetailProps, 'open'> & { runs: Runs; roots: UsageSnapshot['roots']; turns: number }
export function TurnSources({ runs, roots, turns, open }: Props) {
  const { missions, tasks, messages, ranked } = sources(runs, roots)
  const unknown = turns - missions - tasks - messages
  if (unknown < 0) return <p>Turn sources are unavailable because the recorded totals disagree.</p>
  if (!turns) return <p>No turns have started in this project.</p>
  return (
    <>
      <dl className="usage-sources">
        <div>
          <dt>Missions</dt>
          <dd>{missions.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Other tasks</dt>
          <dd>{tasks.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Message chains</dt>
          <dd>{messages.toLocaleString()}</dd>
        </div>
      </dl>
      {unknown > 0 && (
        <p>Unattributed turns · {unknown.toLocaleString()}. Only uniquely linked starts are shown.</p>
      )}
      {ranked.length > 0 && (
        <table className="usage-runs" aria-label="Turns by mission run">
          <thead>
            <tr>
              <th>Mission</th>
              <th aria-sort="descending">Turns</th>
            </tr>
          </thead>
          <tbody>
            {ranked.map(([id, total]) => {
              const { mission, name } = runs.byId.get(id)!
              return (
                <tr key={id}>
                  <th scope="row">
                    <button
                      type="button"
                      className="usage-item"
                      onClick={() => open({ kind: 'missions', id })}
                    >
                      <Target size={15} />
                      <span title={mission.goal}>{name}</span>
                    </button>
                  </th>
                  <td>{total.toLocaleString()}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <p>
        Each start counts once. Retries, delegated work and replies count with the task or message that
        started them.
      </p>
    </>
  )
}
