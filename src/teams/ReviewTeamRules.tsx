import { ArrowRight, Check } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Avatar } from '../Avatar'
import type { Action } from '../types'
import { useIntentKey } from '../useIntentKey'
import type { Suggestion } from './teamConnections'

type Props = {
  current: Suggestion[]
  attempts: Map<string, string>
  foreground?: boolean
  act: Action
  back: (notice?: string) => void
}

function Party({ party }: { party: Suggestion['from'] }) {
  return (
    <span className="rt-party">
      <Avatar skin={party.skin} size={27} />
      <span>
        <strong>
          <bdi>{party.name}</bdi>
        </strong>{' '}
        · <bdi>{party.account}</bdi>
        <span className="rd-muted">
          <bdi>{party.role}</bdi>
        </span>
      </span>
    </span>
  )
}

export function ReviewTeamRules({ current, attempts, foreground, act, back }: Props) {
  const [review] = useState(current)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus()
  }, [])
  const description = useId()
  const [chosen, choose] = useState(new Set<number>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const lock = useRef(false)
  const intent = useIntentKey(attempts)
  const changed = JSON.stringify(review) !== JSON.stringify(current)
  const rules = review.flatMap(({ data }, i) => (chosen.has(i) ? [data] : []))
  const count = rules.length
  const canSelectAll = review.every(({ data }) => data.defer && !data.includeResult)
  const blocked = !count || busy || changed || foreground === false
  async function save() {
    if (blocked || lock.current) return
    lock.current = true
    setBusy(true)
    setError('')
    try {
      const data = count > 1 ? { rules } : rules[0]
      await act(count > 1 ? 'createCompletionRules' : 'completionRule', { ...data, key: intent.keyFor(data) })
      intent.clear()
      back(count === 1 ? 'Saved 1 rule.' : 'Saved ' + count + ' rules.')
    } catch (e) {
      setError(
        (e as { rejected?: boolean })?.rejected && e instanceof Error
          ? e.message
          : 'Save unconfirmed. Check the Map or retry the same selection.',
      )
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  return (
    <>
      <div className="rt-scroll rt-page rt-rule-review">
        <h3 className="rd-title" tabIndex={-1} ref={heading}>
          Choose completion rules
        </h3>
        <p>
          Each selected rule sends a task title and note when the sender finishes work in this project. Tasks
          requiring review wait for acceptance. Rules apply to work already in progress.
        </p>
        {canSelectAll && (
          <button
            type="button"
            className="rd-link"
            disabled={busy || changed}
            onClick={() => {
              choose(new Set(count === review.length ? [] : review.keys()))
              setError('')
            }}
          >
            {count === review.length ? 'Clear selection' : 'Select all'}
          </button>
        )}
        {review.map(({ from, to, data }, i) => (
          <label className="rt-rule-check" key={i}>
            <input
              type="checkbox"
              checked={chosen.has(i)}
              disabled={busy || changed}
              aria-describedby={description + i}
              aria-label={'Notify ' + to.name + ' when ' + from.name + ' finishes'}
              onChange={(e) => {
                const next = new Set(chosen)
                if (e.target.checked) next.add(i)
                else next.delete(i)
                choose(next)
                setError('')
              }}
            />
            <span id={description + i} className="rd-stack rd-tight">
              <span className="rt-rule-address">
                <Party party={from} />
                <ArrowRight size={16} aria-label="to" />
                <Party party={to} />
              </span>
              <span className={data.includeResult || !data.defer ? 'rd-warn' : 'rd-muted'}>
                {data.includeResult ? 'Includes the final report' : 'Task title'}
                {data.defer
                  ? ' · Next assignment'
                  : ' · As soon as possible. May steer work or start a turn.'}
              </span>
              {data.titleContains && (
                <span>
                  Title contains “<bdi>{data.titleContains}</bdi>”
                </span>
              )}
              {data.note && (
                <span dir="auto" className="rt-review-note">
                  {data.note}
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
      {!busy && (changed || error) && (
        <div role="alert" className="rd-alert">
          {changed
            ? 'Connections, agents or the template changed. Go back to check the current rules.'
            : error}
        </div>
      )}
      <div className="rd-foot">
        <button type="button" className="rd-btn" disabled={busy} onClick={() => back()}>
          Back to team
        </button>
        <span className="rd-fill" />
        <button
          type="button"
          className="rd-primary"
          disabled={blocked}
          onClick={(event) => {
            if (event.detail <= 1) void save()
          }}
        >
          <Check size={16} />
          {busy ? 'Saving…' : count === 1 ? 'Save 1 rule' : count ? 'Save ' + count + ' rules' : 'Save rules'}
        </button>
      </div>
    </>
  )
}
