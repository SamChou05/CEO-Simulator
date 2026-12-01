import { useMemo, useState } from 'react'
import { ChevronRight, Workflow } from 'lucide-react'
import { agentLabels } from '../agentLabel'
import { unique } from '../records'
import { OneTimeUpdate, UpdateMode } from './OneTimeUpdate'
import { ruleRows, type useTaskUpdateChoice, type UpdateChoice } from './taskUpdateChoice'
import type { Worker } from '../types'
import { usePanel } from './context'
import './task-updates.css'

type Props = {
  sender: Worker
  title: string
  review: boolean
  settings: ReturnType<typeof useTaskUpdateChoice>
  change: (choice?: UpdateChoice) => void
}

// These are today's rules, not delivery receipts or a promise to send.
// The coordinator evaluates them again at completion, after any review.
export function TaskUpdates({ sender, title, review, settings, change }: Props) {
  const { p, open, busy, panel } = usePanel()
  const { people, stale, choice, editable, current } = settings
  // A shortcut from a connection picks its sender, never an exclusive
  // recipient. Review all applicable project rules before assigning.
  const [expanded, toggle] = useState(panel.tab === 'updates' && panel.worker === sender.id)
  const labels = useMemo(() => agentLabels(p.workers), [p.workers])
  const rules = p.completionRules?.filter((r) => r.from === sender.id && r.to !== sender.id) ?? []
  if (!settings.eligible || (people.size < 2 && !rules.length && !choice)) return null
  const label = (w: Worker) => labels.get(w.id) ?? w.name
  const rows = ruleRows(rules, people, sender, title)
  const active = rows.filter((row) => !row.reason)
  const once = choice?.mode === 'once' ? choice : undefined
  const reports = choice
    ? Number(!!current && once?.includeResult)
    : active.filter(({ rule }) => rule.includeResult).length
  const ruleSummary = stale
    ? 'Waiting for current rules'
    : !rules.length
      ? 'Notify on completion'
      : !active.length
        ? 'No matching updates'
        : [
            review ? 'After approval' : 'On completion',
            active.length > 1 ? active.length + ' agents' : label(active[0].recipient!),
          ].join(' → ')
  const summary =
    stale || !choice
      ? ruleSummary
      : choice.mode === 'off'
        ? 'No automatic updates'
        : current
          ? ['One-time update', label(current)].join(' → ')
          : choice.to
            ? 'Choose the recipient again'
            : 'Choose a recipient'
  const connected = new Set(rules.map((r) => r.to))
  const available = [...people.values()].filter((w) => w.id !== sender.id && !connected.has(w.id))
  function edit(to: string, version: string | null) {
    if (stale || busy) return
    open({
      kind: 'message',
      worker: sender.id,
      source: to,
      tab: 'rule',
      taskRule: { title: title.trim(), cwd: p.cwd, version },
    })
  }
  return (
    <details className="task-updates" open={expanded} onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>
        <Workflow size={15} />
        <span>
          {summary}
          {!stale && reports > 0 && (
            <strong>
              {once || reports === active.length ? 'Includes report' : reports + ' with report'}
            </strong>
          )}
        </span>
        <ChevronRight size={14} />
      </summary>
      {expanded &&
        (stale ? (
          <p className="rd-muted">Check the connection to view completion rules.</p>
        ) : (
          <div className="rd-box">
            {editable && <UpdateMode sender={sender} settings={settings} change={change} />}
            {once ? (
              <OneTimeUpdate sender={sender} settings={settings} change={change} choice={once} />
            ) : choice?.mode === 'off' ? (
              <span className="rd-muted">
                Skip all project completion rules for this task, including rules added later. Other messages
                and task dependencies are unchanged.
              </span>
            ) : (
              <>
                <span className="rd-muted">
                  Rules apply to all matching tasks in this project, including work in progress. Saving a rule
                  is separate from assigning this task.
                </span>
                {rows.map(({ rule, recipient, reason }) => (
                  <div key={rule.id} className="task-update-row">
                    <div>
                      <strong>
                        {label(sender)} → {recipient ? label(recipient) : 'Unavailable'}
                      </strong>
                      <span className="rd-muted">
                        {reason ||
                          [
                            rule.defer ? 'Next assignment' : 'As soon as possible',
                            ['Title', rule.note && 'note', rule.includeResult && 'report']
                              .filter(Boolean)
                              .join(' + '),
                          ].join(' · ')}
                      </span>
                      {rule.titleContains && (
                        <span className="rd-muted">Title contains “{rule.titleContains}”</span>
                      )}
                    </div>
                    {recipient && (
                      <button
                        className="rd-link"
                        type="button"
                        aria-label={'Edit rule for ' + label(recipient)}
                        onClick={() => edit(recipient.id, rule.id)}
                      >
                        Edit rule
                      </button>
                    )}
                  </div>
                ))}
                {!!available.length && (
                  <select
                    aria-label="New completion rule for"
                    value=""
                    onChange={(e) => {
                      if (unique(available, e.target.value)) edit(e.target.value, null)
                    }}
                  >
                    <option value="" disabled>
                      New rule for…
                    </option>
                    {available.map((w) => (
                      <option key={w.id} value={w.id}>
                        {label(w)} · {w.role}
                      </option>
                    ))}
                  </select>
                )}
                {!!active.length && (
                  <span className="rd-muted">
                    Relay checks the latest rules, accounts and queue when the task completes.
                  </span>
                )}
              </>
            )}
          </div>
        ))}
    </details>
  )
}
