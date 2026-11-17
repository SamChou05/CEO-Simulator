import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import { agentLabel } from '../agentLabel'
import { unique } from '../records'
import { turnAccounts } from '../TurnSettings'
import type { Worker, Task } from '../types'
import { threadAccounts } from '../work/threadAccount'
import { usePanel } from './context'
import { updateRecipients } from '../ruleParticipants'
import { ruleRows } from './taskUpdateChoice'

export function DeliveryAddress({ sender, recipient }: { sender: Worker; recipient: Worker }) {
  const { p, snapshot } = usePanel()
  const profiles = threadAccounts(p, turnAccounts(snapshot))
  if (!profiles) return null
  return (
    <span className="rd-muted">
      {profiles(sender)} → {profiles(recipient)}
    </span>
  )
}

export function UpdateAddress({ task, moving }: { task: Task; moving?: boolean }) {
  const { p } = usePanel()
  const choice = task.completionUpdate
  if (task.status === 'completed' || task.status === 'cancelled' || task.planOnly || task.proposal)
    return null
  if (!choice) return p.completionRules?.length && !moving ? <PendingRules task={task} /> : null
  if (choice.mode === 'off')
    return <span className="rd-muted">Automatic completion updates are off for this task.</span>
  const from = unique(p.workers, task.worker)
  const to = unique(p.workers, choice.to)
  const available =
    from &&
    to &&
    !from.archived &&
    !to.archived &&
    from.id === choice.from &&
    ruleAccountsMatch(choice, from, to)
  return (
    <div className="rd-box">
      <strong>One-time update{to && <> → {agentLabel(p.workers, to)}</>}</strong>
      {moving ? (
        <span className="rd-warn">Moving the task turns off automatic updates for this assignment.</span>
      ) : available ? (
        <>
          <DeliveryAddress sender={from} recipient={to} />
          <span>
            {task.review ? 'After approval' : 'On completion'} ·{' '}
            {choice.defer ? 'Next assignment' : 'As soon as possible'} ·{' '}
            {choice.includeResult ? 'Title + report' : 'Title only'}
          </span>
          {choice.note && <span dir="auto">{choice.note}</span>}
          <span className="rd-muted">Replaces project rules for this task.</span>
        </>
      ) : (
        <span className="rd-warn">
          An agent or account is unavailable. Delivery requires both original accounts.
        </span>
      )}
    </div>
  )
}

function PendingRules({ task }: { task: Task }) {
  const { p, snapshot } = usePanel()
  const people = updateRecipients(p, snapshot)
  const sender = people.get(task.worker)
  const rules = p.completionRules?.filter((r) => r.from === task.worker && r.to !== task.worker)
  if (!sender || !rules?.length || unique(p.tasks, task.id) !== task) return null
  if (p.activityStale || p.storageHold || (snapshot && unique(snapshot.projects, p.id) !== p))
    return <span className="rd-warn">Waiting for current completion rules.</span>
  const active = ruleRows(rules, people, sender, task.title).filter(({ reason }) => !reason)
  if (!active.length) return null
  const count = active.filter(({ rule }) => rule.includeResult).length
  return (
    <details className="rd-box">
      <summary>
        {task.review ? 'After approval' : 'On completion'} →{' '}
        {active.length === 1 ? agentLabel(p.workers, active[0].recipient) : active.length + ' agents'}
        {count > 0 && (count === active.length ? ' · Includes report' : ' · ' + count + ' with report')}
      </summary>
      <div className="rd-stack rd-tight">
        {active.map(
          ({ rule, recipient }) =>
            recipient && (
              <div className="rd-stack rd-tight" key={rule.id}>
                <strong>
                  {agentLabel(p.workers, recipient)} ·{' '}
                  {rule.defer ? 'Next assignment' : 'As soon as possible'}
                </strong>
                <DeliveryAddress sender={sender} recipient={recipient} />
                <span>{rule.includeResult ? 'Title and report' : 'Title only'}</span>
                {rule.note && <span dir="auto">{rule.note}</span>}
              </div>
            ),
        )}
        <span className="rd-muted">Relay checks the latest project rules when the task completes.</span>
      </div>
    </details>
  )
}
