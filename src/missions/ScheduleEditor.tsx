import { useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import type { MissionSchedule } from '../../server/missions/schedules.mjs'
import {
  day,
  initialRule,
  outstanding,
  ScheduleDates,
  ScheduleFields,
  timing,
  upcoming,
} from './ScheduleDates'
import { useScheduleLink, workflowIssue, type Library } from './useScheduledTemplates'

const labels = {
  create: 'Schedule review',
  edit: 'Save timing',
  relink: 'Relink workflow',
  pause: 'Pause schedule',
  resume: 'Resume schedule',
  remove: 'Remove schedule',
}
type Mode = keyof typeof labels
export type Change =
  | { mode: 'create'; templateId?: string; base?: never }
  | { mode: Exclude<Mode, 'create'>; base: MissionSchedule; templateId?: never }

type Props = {
  change: Change
  library: Library
  schedules: MissionSchedule[]
  busy: boolean
  cancel: () => void
  save: (type: string, data: Record<string, unknown>, message: string) => void
}

export function ScheduleEditor({ change, library, schedules, busy, cancel, save }: Props) {
  const { mode, base } = change
  const now = Date.now()
  const linking = mode === 'create' || mode === 'relink'
  const adjusting = mode === 'create' || mode === 'edit'
  const destructive = mode === 'remove' || mode === 'pause'
  const replaces = destructive || mode === 'edit'
  const [selection, setSelection] = useState({ id: change.templateId ?? '', text: library.text })
  const [rule, setRule] = useState(() => (mode === 'resume' && base ? base.rule : initialRule(base)))
  const [approved, setApproved] = useState('')
  const [warning, setWarning] = useState('')
  const live = base && schedules.find((row) => row.id === base.id)
  const stale = base && live?.revision !== base.revision
  const ids = new Set(schedules.filter((s) => s.id !== base?.id).map((s) => s.templateId))
  const templates = new Map(library.templates.filter((t) => !ids.has(t.id)).map((t) => [t.id, t.name]))
  const current = useScheduleLink(library, base)
  const proposed = useScheduleLink(library, linking ? selection.id : undefined)
  const source = linking ? proposed : current
  const picked = source?.status === 'ready' ? source : undefined
  const listChanged = linking && selection.id && selection.text !== library.text
  const unchanged =
    mode === 'relink' &&
    picked &&
    picked.ref.templateId === base.templateId &&
    picked.ref.fingerprint === base.fingerprint
  const preview =
    adjusting || mode === 'resume' ? upcoming(rule, now, mode === 'resume' ? base : undefined) : undefined
  const through = base && replaces ? outstanding(base, now) : null
  const sourceOK = destructive || !!picked
  const blocked =
    busy ||
    stale ||
    !sourceOK ||
    listChanged ||
    unchanged ||
    preview?.error ||
    through === undefined ||
    (through && through !== approved) ||
    (linking && !templates.has(selection.id)) ||
    (mode === 'create' && schedules.length >= 100)

  function submit() {
    if (blocked) return
    if (!destructive && !library.current()) {
      setWarning(
        'Local workflows changed or storage is unavailable. Reopen this action to review the current workflow.',
      )
      return
    }
    const clock = Date.now()
    if (base && replaces && outstanding(base, clock) !== through) {
      setApproved('')
      setWarning('A review became due. Check the dates again before continuing.')
      return
    }
    if (
      preview &&
      upcoming(rule, clock, mode === 'resume' ? base : undefined).slots?.[0].instant !==
        preview.slots?.[0].instant
    ) {
      setWarning('The next review changed. Check the time before continuing.')
      return
    }
    // Send only the verified reference and calendar, never the local template.
    if (mode === 'create') {
      if (picked) save('createMissionSchedule', { ...picked.ref, rule }, 'Review scheduled.')
      return
    }
    const identity = { id: base.id, expectedRevision: base.revision }
    switch (mode) {
      case 'edit':
        return save(
          'editMissionSchedule',
          { ...identity, rule, expectedThrough: through },
          'Timing saved. Schedule active.',
        )
      case 'relink':
        if (picked)
          save('editMissionSchedule', { ...identity, ...picked.ref }, 'Workflow relinked. Timing unchanged.')
        return
      case 'pause':
        return save('pauseMissionSchedule', { ...identity, expectedThrough: through }, 'Schedule paused.')
      case 'resume':
        return save('resumeMissionSchedule', identity, 'Schedule resumed.')
      case 'remove':
        return save('removeMissionSchedule', { ...identity, expectedThrough: through }, 'Schedule removed.')
    }
  }
  function select(id: string) {
    setSelection({ id, text: library.text })
    setWarning('')
  }
  return (
    <div className="sm-section">
      <h3>{mode === 'edit' ? 'Edit timing' : labels[mode]}</h3>
      {base && (
        <div>
          <strong>
            {current?.status === 'ready'
              ? current.template.name
              : workflowIssue(current) + ' · ' + base.id.slice(0, 8)}
          </strong>
          <p className="ms-muted">{timing(base.rule)}</p>
        </div>
      )}
      {stale && (
        <p role="alert" className="sm-caution">
          This schedule was changed or removed elsewhere. Return to the list to review the latest version.
        </p>
      )}
      <fieldset disabled={busy || !!stale} className="sm-section">
        {linking && (
          <>
            <label className="ms-field">
              Saved workflow
              <select
                aria-label="Saved workflow"
                value={templates.has(selection.id) ? selection.id : ''}
                onChange={(e) => select(e.target.value)}
              >
                <option value="">Choose a workflow</option>
                {[...templates].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {!templates.size ? (
              <p className="sm-caution">
                {library.templates.length
                  ? 'Every workflow already has a schedule.'
                  : 'No saved workflows in this browser. In the planner, open Templates and save a workflow first.'}
              </p>
            ) : listChanged ? (
              <p role="alert" className="sm-caution">
                The template list changed.{' '}
                <button type="button" className="ms-link" onClick={() => select('')}>
                  Choose again
                </button>
              </p>
            ) : selection.id && !templates.has(selection.id) ? (
              <p className="sm-caution">
                That workflow is missing or already scheduled. Choose another workflow.
              </p>
            ) : unchanged ? (
              <p className="ms-muted">This version is already linked.</p>
            ) : (
              picked && (
                <p className="ms-muted sm-preview">
                  {picked.template.steps.length} {picked.template.steps.length === 1 ? 'stage' : 'stages'} ·{' '}
                  {picked.template.goal || 'No mission goal yet'}
                </p>
              )
            )}
          </>
        )}
        {!destructive && (!library.available || (source && !picked && !listChanged)) && (
          <p role="alert" className="sm-caution">
            {!library.available
              ? 'Scheduling requires saved workflows in persistent browser storage.'
              : workflowIssue(source) +
                '. ' +
                (linking ? 'Choose another workflow.' : 'Relink the workflow before continuing.')}
          </p>
        )}
        {mode === 'create' && schedules.length >= 100 && (
          <p className="sm-caution">
            Remove an existing schedule before adding another. This project has 100 schedules.
          </p>
        )}
        {adjusting && (
          <ScheduleFields
            rule={rule}
            change={(value) => {
              setRule(value)
              setWarning('')
            }}
          />
        )}
        {preview && <ScheduleDates rule={rule} preview={preview} />}
        {mode === 'edit' && (
          <p className="sm-note">
            Saving starts a new active schedule from the first date above, even if this schedule was paused or
            completed.
          </p>
        )}
        {mode === 'relink' && (
          <p className="sm-note">
            The selected workflow replaces the linked version for future and pending reviews. Timing and
            existing runs stay unchanged.
          </p>
        )}
        {mode === 'remove' && (
          <p className="sm-note">
            Remove this schedule permanently? The saved workflow and any launched missions stay unchanged.
          </p>
        )}
        {mode === 'pause' && (
          <p className="sm-note">
            Reviews stop until you resume from a future date. Launched work continues.
          </p>
        )}
        {mode === 'resume' && !preview?.error && (
          <p className="sm-note">Only future reviews will appear. Dates missed while paused stay skipped.</p>
        )}
        {through === undefined && (
          <p role="alert" className="sm-caution">
            This browser can’t verify the pending dates. Review them in Inbox before changing this schedule.
          </p>
        )}
        {through && (
          <label className="sm-caution sm-discard">
            <input
              type="checkbox"
              checked={approved === through}
              onChange={(e) => {
                setApproved(e.target.checked ? through : '')
                setWarning('')
              }}
            />
            <span>
              Discard the pending review{' '}
              {base?.next && base.next.date !== through
                ? 'from ' + day(base.next.date) + ' through ' + day(through)
                : 'for ' + day(through)}
              .
            </span>
          </label>
        )}
        {warning && (
          <p role="alert" className="sm-caution">
            {warning}
          </p>
        )}
        {linking && (
          <div className="ms-muted sm-private">
            <ShieldCheck size={17} />
            <span>
              The host stores timing and a workflow reference. Workflow text stays in this browser until
              launch.
            </span>
          </div>
        )}
      </fieldset>
      <div className="sm-actions">
        <button className="btn" disabled={busy} onClick={cancel}>
          {stale ? 'Show current schedule' : 'Cancel'}
        </button>
        {!stale && (
          <button
            className={'btn ' + (mode === 'remove' ? 'ms-danger' : 'primary')}
            disabled={!!blocked}
            onClick={submit}
          >
            {busy ? 'Saving…' : labels[mode]}
          </button>
        )}
      </div>
    </div>
  )
}
