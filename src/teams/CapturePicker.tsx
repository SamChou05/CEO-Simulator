import { useMemo, useState } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import { Avatar } from '../Avatar'
import { RuleSummary } from './TeamRules'
import { captureIds, reviseCapture, selectCapture, type Capture } from './capture'
import type { Preset } from './presets.mjs'

type Props = {
  source: Capture
  original: Capture
  draft: Preset
  skipped: number
  cancel: () => void
  apply: (capture: Capture, next: Preset) => void
}

export function CapturePicker({ source, original, draft, skipped, cancel, apply }: Props) {
  const [shown, setShown] = useState(source)
  const [ids, setIds] = useState(() => captureIds(original))
  const [filter, setFilter] = useState('')
  const [accept, setAccept] = useState(false)
  const changed = useMemo(
    () => shown !== source && JSON.stringify(shown) !== JSON.stringify(source),
    [shown, source],
  )
  const query = filter.trim().toLowerCase()
  const matches = shown.rows.filter(
    ({ label, member }) => !query || (label + ' ' + member.role).toLowerCase().includes(query),
  )
  const selected = useMemo(() => selectCapture(shown, ids), [shown, ids])
  const { members, rules, dropping, replaceRules } = useMemo(
    () => reviseCapture(draft, original, selected),
    [draft, original, selected],
  )
  const confirm = !!dropping.length || replaceRules
  const disabled = changed || !selected.rows.length || (confirm && !accept)
  function memberName(slot: number) {
    const source = selected.rows[slot]
    const name = members[slot].name.trim()
    return name === source?.member.name ? source.label : name || 'Agent ' + (slot + 1)
  }
  function toggle(rows: Capture['rows'], on: boolean) {
    const next = new Set(ids)
    for (const row of rows) {
      if (on) next.add(row.id)
      else next.delete(row.id)
    }
    setIds(next)
    setAccept(false)
  }
  return (
    <>
      <div className="rt-capture rt-scroll rd-stack">
        <div>
          <h3 className="rd-title">Choose agents</h3>
          <p className="rd-muted">
            Capture active completion rules between selected agents when their accounts match the saved rule.
          </p>
        </div>
        {changed && (
          <div className="rd-alert rd-inline rd-wrap" role="alert">
            <span className="rd-fill">Agents or rules changed. Refresh to review the latest choices.</span>
            <button
              className="rd-btn rd-mini"
              onClick={() => {
                setShown(source)
                setIds(new Set(source.rows.filter((row) => ids.has(row.id)).map((row) => row.id)))
                setAccept(false)
              }}
            >
              <RefreshCw size={13} />
              Refresh choices
            </button>
          </div>
        )}
        {!changed && !!skipped && (
          <p className="rd-muted">Agents with missing or duplicate IDs are unavailable.</p>
        )}
        <div className="rd-inline rd-wrap rt-select-actions">
          <input
            type="search"
            autoFocus
            placeholder="Filter by name or role"
            aria-label="Filter agents"
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
          <button
            className="rd-btn rd-mini"
            disabled={changed || !matches.length}
            onClick={() => toggle(matches, true)}
          >
            {query ? 'All matches' : 'All'}
          </button>
          <button
            className="rd-btn rd-mini"
            disabled={changed || !matches.length}
            onClick={() => toggle(matches, false)}
          >
            {query ? 'Clear matches' : 'None'}
          </button>
        </div>
        <div className="rt-options" role="group" aria-label="Active agents">
          {matches.map((row) => (
            <label key={row.id}>
              <input
                type="checkbox"
                checked={ids.has(row.id)}
                aria-label={'Include ' + row.label}
                disabled={changed}
                onChange={(event) => toggle([row], event.currentTarget.checked)}
              />
              <Avatar skin={row.member.skin} size={26} />
              <span className="rd-fill">
                <strong>
                  <bdi>{row.label}</bdi>
                </strong>
                <span className="rd-muted">{row.member.role}</span>
              </span>
            </label>
          ))}
          {!matches.length && <p className="rd-muted">No matching agents.</p>}
        </div>
        <details className="rt-connections">
          <summary>Agents in template · {members.length}</summary>
          <ul>
            {members.map((member, slot) => (
              <li key={slot}>
                <bdi>{memberName(slot)}</bdi> · <bdi>{member.role}</bdi>
              </li>
            ))}
          </ul>
        </details>
        {!!rules.length && (
          <details className="rt-connections">
            <summary>Included completion rules · {rules.length}</summary>
            {rules.map((rule, index) => (
              <div className="rt-rule" key={index}>
                <RuleSummary rule={rule} fromName={memberName(rule.from)} toName={memberName(rule.to)} />
              </div>
            ))}
          </details>
        )}
        <p className="rd-muted">Edits to retained agents and any manually added agents stay in your draft.</p>
        {confirm && (
          <label className="rt-confirm">
            <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.currentTarget.checked)} />
            <span>
              {!!dropping.length &&
                'Remove edited agents (' + dropping.map((row) => row.label).join(', ') + '). '}
              {replaceRules && 'Replace my edited rules with the selected project rules.'}
            </span>
          </label>
        )}
      </div>
      <div className="rd-foot">
        <div role="status" className="rd-fill rd-muted">
          {selected.rows.length} of {shown.rows.length} selected · {rules.length}{' '}
          {rules.length === 1 ? 'rule' : 'rules'}
        </div>
        <button className="rd-btn" onClick={cancel}>
          Cancel
        </button>
        <button
          className="rd-primary"
          disabled={disabled}
          onClick={() => !disabled && apply(selected, { ...draft, members, rules })}
        >
          <Check size={15} />
          Apply selection
        </button>
      </div>
    </>
  )
}
