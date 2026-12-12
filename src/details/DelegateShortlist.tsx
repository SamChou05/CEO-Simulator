import { useLayoutEffect } from 'react'
import { recipientKey, shortlistAvailable, validShortlist } from '../../server/delegation-target.mjs'
import type { Project, Task, Worker } from '../types'
import type { useTaskDraft } from '../useTaskDraft'

type Form = ReturnType<typeof useTaskDraft>
type Pin = Form['policy']['selected'][number]

// Never repair malformed grants by silently keeping a subset. The user
// can review a fresh selection without losing the rest of the assignment.
export function savedDelegates(p: Project, task?: Task): Pin[] {
  const scope = task?.delegation
  if (!task || scope?.mode !== 'shortlist') return []
  if (!validShortlist(scope.recipients)) return []
  return scope.recipients.map((id) => pinDelegate(p, task.worker, id))
}

function pinDelegate(p: Project, owner: string, id: string): Pin {
  const worker = p.workers.find((w) => w.id === id)
  return {
    id,
    name: worker?.name || id,
    key: worker && shortlistAvailable(p, owner, worker) ? recipientKey(p, worker) : undefined,
  }
}

export function shortlistState(p: Project, owner: string, selected: Pin[]) {
  const eligible = p.workers.filter((w) => shortlistAvailable(p, owner, w))
  const keys = new Map(eligible.map((w) => [w.id, recipientKey(p, w)]))
  const stale = selected.filter((pin) => !pin.key || keys.get(pin.id) !== pin.key)
  const error = stale.length
    ? 'Remove changed or unavailable agents. Select them again to confirm their current settings.'
    : !selected.length
      ? 'Select at least one eligible agent for automatic delegation.'
      : !validShortlist(selected.map((pin) => pin.id))
        ? 'Choose up to 50 different agents.'
        : ''
  return { eligible, stale, error }
}

function profile(p: Project, worker: Worker) {
  return [worker.role, worker.cwd || p.cwd, worker.cwd ? worker.branch : p.branch].filter(Boolean).join(' · ')
}

export function DelegateShortlist({
  p,
  form,
  state,
}: {
  p: Project
  form: Form
  state: ReturnType<typeof shortlistState>
}) {
  const { selected } = form.policy
  const setSelected = (next: Pin[]) => form.update({ policy: { ...form.policy, selected: next } })
  const remove = (id: string) => setSelected(selected.filter((pin) => pin.id !== id))
  // A transient opt-out or archive invalidates this review even if the next
  // roster update brings back the same name and checkout.
  useLayoutEffect(() => {
    if (state.stale.some((pin) => pin.key))
      setSelected(selected.map((pin) => (state.stale.includes(pin) ? { ...pin, key: undefined } : pin)))
  })

  return (
    <>
      <span className="rd-muted">
        The lead can assign automatic subtasks only to these agents and cannot create new ones.
      </span>
      <div className="rd-choices" role="group" aria-label="Selected agents only">
        {state.stale.map(({ id, name }) => (
          <label className="rd-check" key={'stale-' + id}>
            <input type="checkbox" checked onChange={() => remove(id)} />
            <span className="rd-fill rd-warn">
              {name} {name !== id && '· ' + id} · Changed or unavailable
            </span>
          </label>
        ))}
        {state.eligible.map((worker) => {
          const checked = selected.some((pin) => pin.id === worker.id)
          if (state.stale.some((pin) => pin.id === worker.id)) return null
          return (
            <label className="rd-check" key={'eligible-' + worker.id}>
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && selected.length >= 50}
                onChange={() =>
                  checked
                    ? remove(worker.id)
                    : setSelected([...selected, pinDelegate(p, form.worker, worker.id)])
                }
              />
              <span className="rd-fill">
                {worker.name}
                <span className="rd-muted" style={{ display: 'block' }}>
                  {profile(p, worker)}
                </span>
              </span>
            </label>
          )
        })}
        {!state.eligible.length && (
          <span className="rd-muted">No eligible agents. Check names and opt-ins.</span>
        )}
      </div>
      <span className="rd-muted">
        {selected.length} selected · {state.eligible.length} eligible
        {state.eligible.length > 50 && ' · Choose up to 50'}
      </span>
    </>
  )
}

export function ShortlistReceipt({ selected }: { selected: Pin[] }) {
  if (!selected.length)
    return <span className="rd-warn">Invalid selection · Automatic delegation unavailable.</span>
  return (
    <span className="rd-muted">
      {selected
        .map(({ id, name, key }) =>
          key ? name : name + (id === name ? ' (unavailable)' : ' (' + id + ' unavailable)'),
        )
        .join(', ')}{' '}
      · No new agents. Manual assignments and messages stay available.
    </span>
  )
}
