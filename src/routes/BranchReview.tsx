import { ArrowLeft, ArrowRight, Check, CircleCheck, ShieldCheck } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { Avatar } from '../Avatar'
import type { Action } from '../types'
import { useIntentKey } from '../useIntentKey'
import { ruleCount, type ReviewRow } from './branches'

type Props = {
  rows: ReviewRow[]
  unchanged: () => boolean
  act: Action
  attempts: Map<string, string>
  back: () => void
  close: () => void
  busy: boolean
  saving: (value: boolean) => void
}

function Party({ party }: { party: ReviewRow['from'] }) {
  return (
    <span className="bb-party">
      <Avatar skin={party.skin} size={32} />
      <span>
        <strong>
          <bdi>{party.name}</bdi>
        </strong>
        <small>
          <bdi>{party.role}</bdi> · <bdi>{party.account}</bdi>
        </small>
      </span>
    </span>
  )
}

export function BranchReview({ rows, unchanged, act, attempts, back, close, busy, saving }: Props) {
  const [review] = useState(rows)
  const [selected, select] = useState(new Set<number>())
  const [error, report] = useState('')
  const [confirmed, confirm] = useState(0)
  const [changed, invalidate] = useState(false)
  const lock = useRef(false)
  const intent = useIntentKey(attempts)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => heading.current?.focus(), [confirmed])
  // A disappearing account, even for a single snapshot, retires the review.
  if (!busy && !confirmed && !changed && JSON.stringify(rows) !== JSON.stringify(review)) invalidate(true)
  const rules = review.flatMap(({ data }, i) => (selected.has(i) ? [data] : []))
  const count = rules.length
  const tooMany = new Set(rules.flatMap((r) => [r.from, r.to])).size > 100
  const safe = review.flatMap(({ data }, i) => (data.defer && !data.includeResult ? [i] : []))
  const disabled = busy || changed
  async function apply() {
    if (disabled || lock.current || !count || tooMany) return
    if (!unchanged()) return invalidate(true)
    lock.current = true
    saving(true)
    report('')
    try {
      const payload = count === 1 ? rules[0] : { rules }
      const receipt = await act(count === 1 ? 'completionRule' : 'createCompletionRules', {
        ...payload,
        key: intent.keyFor(payload),
      })
      const ids = count === 1 ? [receipt] : receipt
      if (
        !Array.isArray(ids) ||
        ids.length !== count ||
        new Set(ids).size !== count ||
        !ids.every(identifier)
      )
        throw new Error()
      intent.clear()
      confirm(count)
    } catch (e) {
      report(
        (e as { rejected?: boolean })?.rejected && e instanceof Error
          ? e.message
          : 'Save unconfirmed. Check the Rules layer or retry the same selection.',
      )
    } finally {
      lock.current = false
      saving(false)
    }
  }

  if (confirmed)
    return (
      <>
        <div className="bb-success">
          <CircleCheck size={34} aria-hidden />
          <h3 tabIndex={-1} ref={heading}>
            Saved {ruleCount(confirmed)}
          </h3>
          <p>
            Saving sent no messages. You can pause or edit each rule on the Map. Your draft stays in this
            browser.
          </p>
          <button className="btn primary" onClick={close}>
            Back to Map
          </button>
          <button className="bb-link" onClick={back}>
            Continue editing
          </button>
        </div>
      </>
    )
  return (
    <>
      <div className="bb-review">
        <div className="bb-review-body">
          <h3 tabIndex={-1} ref={heading}>
            Review new rules
          </h3>
          <p>
            Choose which branches to activate. Each matching task sends its title after completion and any
            required approval. This includes work in progress. A task’s own delivery choice takes precedence.
          </p>
          <div className="bb-row">
            <strong>
              {count} of {review.length} selected
            </strong>
            {safe.length > 0 && (
              <button
                className="bb-link"
                disabled={disabled}
                onClick={() => {
                  select(new Set([...selected, ...safe]))
                  report('')
                }}
              >
                {safe.length === review.length ? 'Select all' : 'Select deferred updates without reports'}
              </button>
            )}
            {count > 0 && (
              <button
                className="bb-link"
                disabled={disabled}
                onClick={() => {
                  select(new Set())
                  report('')
                }}
              >
                Clear
              </button>
            )}
          </div>
          {review.map(({ from, to, data }, i) => (
            <label key={i} className="bb-review-item">
              <input
                type="checkbox"
                aria-label={'Activate ' + from.name + ' → ' + to.name}
                checked={selected.has(i)}
                disabled={disabled}
                onChange={(event) => {
                  const next = new Set(selected)
                  if (event.target.checked) next.add(i)
                  else next.delete(i)
                  select(next)
                  report('')
                }}
              />
              <span>
                <span className="bb-party-row">
                  <Party party={from} />
                  <ArrowRight size={17} aria-label="to" />
                  <Party party={to} />
                </span>
                <span>
                  {data.titleContains ? (
                    <>
                      Title contains “<bdi>{data.titleContains}</bdi>”
                    </>
                  ) : (
                    'Every eligible task'
                  )}
                </span>
                <span className={data.includeResult || !data.defer ? 'bb-warn' : ''}>
                  {data.includeResult
                    ? 'Includes the final report if available'
                    : 'Title' + (data.note ? ' and note' : ' only')}
                  {data.defer
                    ? ' · Next assignment'
                    : ' · As soon as possible. May steer work or start a turn.'}
                </span>
                {data.note && (
                  <span className="bb-note" dir="auto">
                    {data.note}
                  </span>
                )}
              </span>
            </label>
          ))}
        </div>
      </div>
      {(changed || tooMany || error) && (
        <div role="alert" className="bb-alert">
          {changed
            ? 'Agents, rules or the draft changed. Go back to review the latest branches.'
            : tooMany
              ? 'Choose up to 100 agents per save.'
              : error}
        </div>
      )}
      <div className="bb-footer">
        <button className="btn" disabled={busy} onClick={back}>
          <ArrowLeft size={15} />
          Back
        </button>
        <span className="bb-spacer" />
        <small className="bb-desktop">
          <ShieldCheck size={15} />
          Saving sends no messages
        </small>
        <button
          className="btn primary"
          disabled={disabled || tooMany || !count}
          onClick={(event) => {
            if (event.detail <= 1) void apply()
          }}
        >
          <Check size={16} />
          {busy ? 'Saving…' : count ? 'Save ' + ruleCount(count) : 'Save rules'}
        </button>
      </div>
    </>
  )
}
