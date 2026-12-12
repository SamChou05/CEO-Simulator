import type { DetailProps, Project, Task } from '../types'
import type { ReproCheck } from './repro'
import { actionKey, earlierAttempt, linkedRetest, type LinkedRetest } from './linkedRetests'
import { taskReceiptState, unique } from './taskReceipt'

const filters = ['all', 'due', 'fail'] as const
export type ShelfFilter = (typeof filters)[number]
const labels = { all: 'All', due: 'Due', fail: 'Failed' }

export type ShelfRow = {
  check: ReproCheck
  task?: Task
  link?: LinkedRetest
  historical: boolean
  verdict: string
}

export function shelfRows(p: Project, checks: ReproCheck[], stale: boolean) {
  const all = checks.map((check): ShelfRow => {
    const task = unique(p.tasks, check.taskId)
    const link = task && !stale ? linkedRetest(p, task, check) : undefined
    const result = check.result
    const historical =
      !!result &&
      (stale ||
        (link
          ? link.status !== 'pass' && link.status !== 'fail'
          : taskReceiptState(p, check, result.receipt) === 'historical'))
    let verdict = result ? (result.status === 'pass' ? 'Passed' : 'Failed') : 'Not retested'
    if (link?.status === 'due') verdict = 'Retest due'
    else if (historical) verdict = 'Previous · ' + verdict
    return { check, task, link, historical, verdict }
  })
  return {
    all,
    due: all.filter(({ link }) => link?.status === 'due'),
    fail: all.filter(({ link }) => link?.status === 'fail'),
  }
}

export function ShelfFilters({
  rows,
  active,
  choose,
}: {
  rows: ReturnType<typeof shelfRows>
  active: ShelfFilter
  choose: (filter: ShelfFilter) => void
}) {
  return (
    <>
      <div className="pv-shelf-filters" role="group" aria-label="Filter saved checks">
        {filters.map((filter) => (
          <button key={filter} type="button" aria-pressed={active === filter} onClick={() => choose(filter)}>
            {labels[filter]} {rows[filter].length}
          </button>
        ))}
      </div>
      {!rows[active].length && (
        <p role="status">
          {active === 'due'
            ? 'No due checks match a current linked attempt.'
            : 'No failed retests for current attempts.'}{' '}
          Choose All to see every check.
        </p>
      )}
    </>
  )
}

// Full paths, branches and titles remain available in Steps and results.
function compact(value: string) {
  return value.length > 34 ? '…' + value.slice(-32) : value
}

export function ShelfFix({
  p,
  task,
  link,
  open,
}: Pick<DetailProps, 'p' | 'open'> & { task: Task; link: LinkedRetest }) {
  const { check, status, target, conflict } = link
  // An accepted review can still match a saved observation. Only the live
  // target can identify a pending review to open.
  const review = target?.review
  const prior = status === 'due' && check.result && earlierAttempt(p, task, check)
  return (
    <div className="pv-shelf-fix">
      <button
        type="button"
        key={actionKey(link)}
        className="pv-text-button"
        title={task.title}
        onClick={() =>
          open(
            review
              ? { kind: 'issue', id: review.id, task: task.id, target: check.id }
              : { kind: 'task', id: task.id },
          )
        }
      >
        {review ? 'Open review' : 'Open task'} · {task.title}
      </button>
      {target ? (
        <div>
          Attempt {task.attempts?.length}
          {target.branch && (
            <>
              {' '}
              · <bdi title={target.branch}>{compact(target.branch)}</bdi>
            </>
          )}
          {' · '}
          <bdi title={target.cwd}>{target.cwd ? compact(target.cwd) : 'Checkout not recorded'}</bdi>
        </div>
      ) : (
        <div>{conflict ? 'Checkout mismatch' : 'No verified current attempt'}</div>
      )}
      {status === 'due' && check.result && (
        <div>
          <span>Previous · {check.result.status === 'pass' ? 'Passed' : 'Failed'}</span>
          {prior && ' · Attempt ' + prior}
        </div>
      )}
    </div>
  )
}
