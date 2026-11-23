import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronRight,
  CircleCheck,
  GitFork,
  MousePointer2,
  Trash2,
} from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { completionText, matchesCompletionTitle, validTitleFilter } from '../../server/completion-text.mjs'
import { accentStyle, useMapAccents } from '../office/mapAccents'
import { colors, type Hue } from '../workspaceColors'
import { branchProblem, branchTitle, direction, type Branch, type Roster } from './branches'

type Props = {
  roster: Roster
  branches: Branch[]
  selected?: Branch
  choose: (b?: Branch) => void
  change: (b?: Branch) => void
  changed: Set<string>
  test: string
  inspect: (b: Branch) => void
}

export function BranchSettings({
  roster,
  branches,
  selected: b,
  choose,
  change,
  changed,
  test,
  inspect,
}: Props) {
  const title = useRef<HTMLHeadingElement>(null)
  const accents = useMapAccents()
  const key = b && direction(b)
  const name = (id: string) => roster.people.get(id)?.name ?? 'Unavailable'
  const label = (b: Branch) => name(b.from) + ' → ' + name(b.to)
  useLayoutEffect(() => {
    if (!key) return
    title.current?.focus({ preventScroll: true })
    title.current?.parentElement?.scrollTo(0, 0)
  }, [key])
  if (!b || !key)
    return (
      <div className="bb-sidebar">
        <h3>Draft branches</h3>
        {branches.length ? (
          <>
            <p>Choose a branch to edit what it sends. Every matching branch runs independently.</p>
            <div className="bb-index">
              {branches.map((r) => {
                const problem = changed.has(direction(r))
                  ? 'Agent or account changed'
                  : branchProblem(roster, r)
                return (
                  <button
                    type="button"
                    key={direction(r)}
                    onClick={() => choose(r)}
                    style={accentStyle(r.color ?? accents.sender(r.to) ?? 'Violet')}
                  >
                    <span className="bb-dot" />
                    <span>
                      <strong>{label(r)}</strong>
                      <small className={problem ? 'bb-warn' : ''}>{problem || branchTitle(r)}</small>
                    </span>
                    <ChevronRight size={16} />
                  </button>
                )
              })}
            </div>
          </>
        ) : (
          <>
            <p>Create a rule for each agent who should hear when the sender finishes a task.</p>
            <div className="bb-guide">
              <span>
                <MousePointer2 size={18} />
                <strong>Connect agents</strong>Select a sender on the left, then choose one or more
                recipients.
              </span>
              <span>
                <GitFork size={18} />
                <strong>Set each condition</strong>For example, send titles with “login” to QA and “copy” to a
                writer.
              </span>
              <span>
                <CircleCheck size={18} />
                <strong>Test before saving</strong>Try a task title on the canvas. All matching branches can
                send an update.
              </span>
            </div>
          </>
        )}
      </div>
    )

  const stale = changed.has(key)
  const saved = roster.existing.get(key)
  const filtered = b.titleContains !== null
  const invalid = filtered && !validTitleFilter(b.titleContains)
  const sample = test.trim() || b.titleContains?.trim() || 'Fix the checkout form'
  const color = b.color ?? accents.sender(b.to)
  const blocked = !!saved || stale
  return (
    <div className="bb-sidebar">
      <h3 ref={title} tabIndex={-1}>
        <button type="button" className="bb-link" onClick={() => choose()}>
          <ArrowLeft size={15} />
          All branches
        </button>
      </h3>
      <div className="bb-heading">
        {branches.length === 1 ? (
          <strong>
            <bdi>{name(b.from)}</bdi>
            <ArrowRight size={16} aria-label="to" />
            <bdi>{name(b.to)}</bdi>
          </strong>
        ) : (
          <select
            aria-label="Edit draft branch"
            title={label(b)}
            value={key}
            onChange={(e) => choose(branches.find((r) => direction(r) === e.target.value))}
          >
            {branches.map((r) => (
              <option key={direction(r)} value={direction(r)}>
                {label(r)}
              </option>
            ))}
          </select>
        )}
        <button
          className="icon-btn"
          aria-label="Remove draft branch"
          title="Remove draft branch"
          onClick={() => change()}
        >
          <Trash2 size={16} />
        </button>
      </div>
      {blocked && (
        <div className="bb-alert" role="alert">
          {stale
            ? 'Agent or account changed. Remove this draft branch and choose the agents again.'
            : 'A saved rule already covers this direction. The draft cannot replace it.'}
          {!stale && saved?.link && (
            <button className="bb-link" onClick={() => inspect(b)}>
              Open saved rule
            </button>
          )}
        </div>
      )}
      <fieldset disabled={blocked} aria-label={label(b)}>
        <label>
          When the sender finishes
          <select
            aria-label="Task condition"
            value={filtered ? 'match' : 'all'}
            onChange={(e) => change({ ...b, titleContains: e.target.value === 'match' ? '' : null })}
          >
            <option value="all">Every eligible task</option>
            <option value="match">Title contains…</option>
          </select>
        </label>
        {filtered && (
          <div>
            <input
              type="text"
              aria-label="Title contains"
              maxLength={100}
              value={b.titleContains!}
              placeholder="e.g. checkout"
              autoComplete="off"
              onChange={(e) => change({ ...b, titleContains: e.target.value })}
            />
            <small className={invalid ? 'bb-warn' : ''}>
              {invalid
                ? 'Enter a phrase on one line, up to 100 characters.'
                : 'Matches a literal phrase, ignoring case.'}
            </small>
          </div>
        )}
        <label>
          Note to recipient
          <textarea
            maxLength={500}
            rows={3}
            placeholder="Optional · What should they know?"
            value={b.note}
            onChange={(e) => change({ ...b, note: e.target.value })}
          />
        </label>
        <label className="bb-check">
          <input
            type="checkbox"
            checked={b.includeResult}
            onChange={(e) => change({ ...b, includeResult: e.target.checked })}
          />
          Include the final report
        </label>
        <label>
          Delivery
          <select
            value={b.defer ? 'later' : 'now'}
            onChange={(e) => change({ ...b, defer: e.target.value === 'later' })}
          >
            <option value="later">Next assignment</option>
            <option value="now">As soon as possible</option>
          </select>
        </label>
        <small className={b.defer ? '' : 'bb-warn'}>
          {b.defer ? 'Waits for the recipient’s next assignment.' : 'May steer work or start a new turn.'}
        </small>
        <div className="bb-colors" role="group" aria-label="Branch color">
          <span>Line color</span>
          {(Object.keys(colors) as Hue[]).map((c) => (
            <button
              key={c}
              type="button"
              style={accentStyle(c)}
              aria-label={c}
              title={c}
              aria-pressed={c === color}
              onClick={() => change({ ...b, color: c })}
            >
              {c === color && <Check size={14} />}
            </button>
          ))}
        </div>
        <details key={key}>
          <summary>Preview message</summary>
          {invalid || !matchesCompletionTitle(sample, b.titleContains ?? undefined) ? (
            <p>This title would skip the branch.</p>
          ) : (
            <>
              <div className="bb-note" dir="auto">
                {completionText(
                  { ...b, note: b.note.trim() },
                  { title: sample, result: 'Example report excerpt' },
                )}
              </div>
              <small>
                Sample only.
                {b.includeResult && ' Reports are included when available, up to 2,400 characters.'}
              </small>
            </>
          )}
        </details>
      </fieldset>
    </div>
  )
}
