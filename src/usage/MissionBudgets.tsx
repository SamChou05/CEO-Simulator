import { useId, useState } from 'react'
import { MessagesSquare, ClipboardList, Target } from 'lucide-react'
import { Avatar } from '../Avatar'
import type { Action, DetailProps } from '../types'
import type { UsageSnapshot } from './Usage'
import './MissionBudgets.css'

type Mission = NonNullable<UsageSnapshot['missions']>[number]
type Open = Pick<DetailProps, 'open'>
type Work = Open & Pick<DetailProps, 'p'> & { wait: UsageSnapshot['waits'][number] }

function MissionName({ mission, open }: Open & { mission: Mission }) {
  return (
    <button
      type="button"
      aria-label={'Open mission ' + mission.goal}
      onClick={() => open({ kind: 'missions', id: mission.id })}
    >
      <Target size={15} />
      <span title={mission.goal}>{mission.goal}</span>
    </button>
  )
}

export function MissionBudgets({ missions, open }: Open & Pick<UsageSnapshot, 'missions'>) {
  if (!missions?.length) return null
  return (
    <section className="usage-missions" aria-label="Mission budgets">
      <div className="usage-mission-line">
        <h3>Mission budgets</h3>
        <small>Lifetime turns</small>
      </div>
      {missions.map((mission) => {
        const { id, total, turnLimit } = mission
        return (
          <div className="usage-mission-line" key={id}>
            <MissionName mission={mission} open={open} />
            <span>
              <strong>{total.toLocaleString()}</strong> / {turnLimit.toLocaleString()}
            </span>
          </div>
        )
      })}
      <p>Each mission counts turns across all steps, delegated work and messages.</p>
    </section>
  )
}

function WaitingWork({ wait, p, open }: Work) {
  const worker = p.workers.find((w) => w.id === wait.worker)
  const message = p.messages.find((m) => m.id === wait.message)
  const task = p.tasks.find(
    (t) => t.id === wait.task || (!wait.task && !message && 'task:' + t.id === wait.workRoot),
  )
  return (
    <div className="usage-mission-wait">
      {worker ? (
        <button
          type="button"
          aria-label={'Open agent ' + worker.name}
          onClick={() => open({ kind: 'thread', id: worker.id })}
        >
          <Avatar skin={worker.skin} size={17} />
          <span title={worker.name}>{worker.name}</span>
        </button>
      ) : (
        <span>Unknown agent</span>
      )}
      <div>
        {task && (
          <button
            type="button"
            aria-label={'Open task ' + task.title}
            onClick={() => open({ kind: 'task', id: task.id })}
          >
            <ClipboardList size={14} />
            <span title={task.title}>{task.title}</span>
          </button>
        )}
        {message && (
          <button
            type="button"
            aria-label={'Open message ' + message.text}
            onClick={() => open({ kind: 'message', id: message.id })}
          >
            <MessagesSquare size={14} />
            <span title={message.text}>{message.text}</span>
          </button>
        )}
        {!task && !message && <p>{wait.reason}</p>}
      </div>
    </div>
  )
}

function Increase({ mission, act }: { mission: Mission; act: Action }) {
  const { id: missionId, goal, total, turnLimit } = mission
  const max = 1_000_000 - turnLimit
  const [value, setValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const hint = useId()
  const additional = Number(value)
  const valid = /^\d+$/.test(value) && additional >= 1 && additional <= max
  if (max <= 0) return <p>This mission has reached the maximum of 1,000,000 turns.</p>

  async function increase() {
    if (!valid || saving) return
    setSaving(true)
    setError('')
    try {
      await act('usageMissionIncrease', { missionId, total, turnLimit, additional })
      setValue('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not increase the mission limit.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <form
      aria-label={'Increase mission limit for ' + goal}
      onSubmit={(event) => {
        event.preventDefault()
        void increase()
      }}
    >
      <div className="usage-mission-action">
        <label>
          Additional turns
          <input
            type="number"
            name="additional"
            inputMode="numeric"
            step={1}
            min={1}
            max={max}
            required
            value={value}
            disabled={saving}
            aria-invalid={!!value && !valid}
            aria-describedby={hint}
            onChange={(event) => {
              setValue(event.target.value)
              setError('')
            }}
          />
        </label>
        <button className="btn primary" disabled={!valid || saving}>
          {saving ? 'Increasing…' : 'Increase mission limit'}
        </button>
      </div>
      <p id={hint} aria-live="polite">
        {valid
          ? 'New mission limit · ' + (turnLimit + additional).toLocaleString() + ' turns'
          : max === 1
            ? 'You can add one more turn.'
            : 'Enter a whole number from 1 to ' + max.toLocaleString() + '.'}
      </p>
      {error && <p role="alert">{error}</p>}
    </form>
  )
}

export function MissionHold({
  mission,
  waits,
  p,
  open,
  act,
}: Pick<DetailProps, 'p' | 'open' | 'act'> & {
  mission: Mission
  waits: UsageSnapshot['waits']
}) {
  return (
    <div className="usage-mission-hold">
      <MissionName mission={mission} open={open} />
      <p>
        <strong>
          Mission limit reached · {mission.total.toLocaleString()} / {mission.turnLimit.toLocaleString()}{' '}
          {mission.turnLimit === 1 ? 'turn' : 'turns'}.
        </strong>{' '}
        Project limits and task renewals leave this limit unchanged.
      </p>
      {waits.map((wait) => (
        <WaitingWork key={wait.worker} p={p} wait={wait} open={open} />
      ))}
      <Increase key={mission.total + '/' + mission.turnLimit} mission={mission} act={act} />
    </div>
  )
}
