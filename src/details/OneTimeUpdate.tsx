import { address } from '../ruleParticipants'
import type { Once, UpdateChoice, useTaskUpdateChoice } from './taskUpdateChoice'
import type { Worker } from '../types'
import { DeliveryAddress } from './UpdateAddress'
import { ThreadList } from './AgentRows'

type Props = {
  sender: Worker
  settings: ReturnType<typeof useTaskUpdateChoice>
  change: (value?: UpdateChoice) => void
}

export function UpdateMode({ sender, settings, change }: Props) {
  const { choice } = settings
  return (
    <label className="rd-field">
      Completion updates
      <select
        value={choice?.mode ?? 'rules'}
        onChange={(e) => {
          const mode = e.target.value
          if (mode === 'once')
            change({
              mode,
              from: sender.id,
              to: '',
              note: '',
              endpoints: [],
              defer: true,
              includeResult: false,
            })
          else change(mode === 'off' ? { mode } : undefined)
        }}
      >
        <option value="rules">Use project rules</option>
        <option value="once">One-time update</option>
        <option value="off">No automatic updates</option>
      </select>
    </label>
  )
}

export function OneTimeUpdate({ sender, settings, change, choice }: Props & { choice: Once }) {
  const { people, current } = settings
  const recipients = [...people.values()].filter((w) => w !== sender)
  return (
    <>
      <span className="rd-muted">
        This replaces all project rules for this task only. Send the task title and an optional note when it
        completes.
      </span>
      <label className="rd-field">
        Notify agent
        <select
          value={current?.id ?? ''}
          required
          onChange={(e) => {
            const recipient = people.get(e.target.value)
            if (recipient && recipient !== sender) change({ ...choice, ...address(sender, recipient) })
          }}
        >
          <option value="" disabled>
            Choose a teammate…
          </option>
          <ThreadList workers={recipients} />
        </select>
      </label>
      {!current && (choice.to || !recipients.length) && (
        <span className="rd-warn" role="alert">
          {recipients.length
            ? 'An agent or account changed. Choose the recipient again.'
            : 'No eligible teammate. Choose another update option.'}
        </span>
      )}
      {current && <DeliveryAddress sender={sender} recipient={current} />}
      <label className="rd-field">
        Note to recipient (optional)
        <textarea
          rows={2}
          maxLength={500}
          value={choice.note}
          onChange={(e) => change({ ...choice, note: e.target.value })}
          placeholder="What should they check?"
        />
      </label>
      <label className="rd-check">
        <input
          type="checkbox"
          checked={choice.includeResult}
          onChange={(e) => change({ ...choice, includeResult: e.target.checked })}
        />
        Include the final report (up to 2,400 characters)
      </label>
      <label className="rd-field">
        Delivery
        <select
          value={choice.defer ? 'next' : 'now'}
          onChange={(e) => change({ ...choice, defer: e.target.value === 'next' })}
        >
          <option value="next">With the next assignment</option>
          <option value="now">As soon as possible</option>
        </select>
      </label>
      <span className="rd-muted">
        {choice.defer
          ? 'No extra turn. A full queue skips the update and records it in Activity.'
          : 'May interrupt work or start a new turn. Queue pauses and usage limits still apply.'}
      </span>
    </>
  )
}
