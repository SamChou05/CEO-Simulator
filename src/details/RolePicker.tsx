import { useMemo, useState } from 'react'
import { ArrowLeft, Check, Library } from 'lucide-react'
import { resolveTurnPlan, roleModel } from '../../server/turn-settings.mjs'
import { useLocalText } from '../localDrafts'
import { readPresets, resolveNames, starters, type Role } from '../teams/presets.mjs'
import type { Project, Snapshot } from '../types'
import { usePanel } from './context'
import './role-picker.css'

export type RoleDraft = Pick<Role, 'name' | 'role' | 'model' | 'effort' | 'instructions'>

const defaultLabel = (accountDefault?: boolean, role?: string) =>
  role ? 'Role default' : accountDefault ? 'Account default' : 'Project default'

// An effort belongs to the selected model. Don't transfer it to a different
// model when an account no longer offers the one in the template.
export function roleSettings(
  { model, effort }: Pick<RoleDraft, 'model' | 'effort'>,
  p: Project,
  snapshot?: Snapshot,
  accountDefault?: boolean,
  lead?: boolean,
) {
  if (p.demo) return { model: '', effort: '', warning: '' }
  const models = snapshot?.models ?? []
  const role = roleModel(p, { lead })
  const defaultId = role || p.model || snapshot?.defaultModel
  const selected = models.find((m) => m.id === (model || defaultId))
  // An empty catalog can mean offline. Only require a replacement when
  // the catalog actually lists alternatives and excludes the default.
  if (!selected && defaultId && models.length && !models.some((m) => m.id === defaultId))
    return {
      model: '',
      effort: '',
      chooseModel: true,
      warning:
        (model && model !== defaultId ? 'Model “' + model + '” is unavailable. ' : '') +
        defaultLabel(accountDefault, role) +
        ' “' +
        defaultId +
        '” is unavailable. Choose a model in the draft.',
    }
  if (model && !selected)
    return {
      model: '',
      effort: '',
      warning:
        (models.length
          ? 'Model “' + model + '” is unavailable.'
          : 'Relay can’t verify the “' + model + '” model override.') +
        (role
          ? ' Use the role default instead.'
          : accountDefault
            ? ' Use the account defaults instead.'
            : ' Use the project defaults instead.'),
    }
  if (effort && !selected?.efforts?.includes(effort))
    return {
      model,
      effort: '',
      warning: selected?.efforts?.length
        ? 'Reasoning effort “' + effort + '” is unavailable. Use the default effort instead.'
        : 'Relay can’t verify the “' + effort + '” effort override. Use the default effort instead.',
    }
  return { model, effort, warning: '' }
}

export function RolePicker({
  draft,
  accountId,
  lead,
  accountDefault,
  apply,
  back,
}: {
  draft: RoleDraft
  accountId?: string
  lead?: boolean
  accountDefault?: boolean
  apply: (values: RoleDraft) => void
  back: () => void
}) {
  const { p, snapshot, busy } = usePanel()
  const { text } = useLocalText(p.demo ? 'relay:teams:v1:demo' : 'relay:teams:v1')
  const choices = useMemo(() => {
    const saved = readPresets(text)
    return [...saved, ...starters].flatMap((preset, i) =>
      preset.members.map((member, j) => ({
        id: JSON.stringify([preset.id, j]),
        label: preset.name + ' · ' + member.name,
        member,
        saved: i < saved.length,
      })),
    )
  }, [text])
  // A cross-tab save can replace a member at the same index. Require a
  // fresh selection instead of silently applying that member's replacement.
  const [selected, select] = useState(choices[0])
  const current = choices.find((c) => c.id === selected.id)
  const stale = JSON.stringify(current) !== JSON.stringify(selected)
  const { member } = selected
  const { model, effort, warning, chooseModel } = roleSettings(member, p, snapshot, accountDefault, lead)
  const { settings: effective, hold } = resolveTurnPlan(p, { model, effort, accountId, lead }, snapshot)
  const managed = p.effortPolicy && p.effortPolicy !== 'off'
  const values: RoleDraft = {
    name: draft.name.trim()
      ? draft.name
      : resolveNames([{ ...member, name: member.name.replace(/[\r\n]+/g, ' ') }], p.workers)[0].name,
    role: member.role.replace(/[\r\n]+/g, ' '),
    instructions: member.instructions.replace(/\r\n?/g, '\n'),
    model,
    effort,
  }
  const replacing = (['role', 'instructions', 'model', 'effort'] as const).some(
    (key) => draft[key] && draft[key] !== values[key],
  )
  const [confirmed, confirm] = useState('')
  const review = JSON.stringify([selected.id, values, effective, warning, accountDefault])
  const replacement = p.demo
    ? 'Replace my role and instructions.'
    : 'Replace my role, instructions and model settings.'
  const fallback = chooseModel ? 'Apply without model settings.' : 'Use the defaults shown.'
  const needsConfirmation = replacing || !!warning
  return (
    <>
      <div className="rd-head">
        <div className="rd-symbol">
          <Library size={18} />
        </div>
        <div className="rd-fill">
          <h2>Choose a role</h2>
          <div className="rd-muted rd-ellipsis">
            Add agent · {p.name}
            {p.demo ? ' · Demo' : ''}
          </div>
        </div>
      </div>
      <div
        className="rd-form rd-role-picker"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            back()
          }
        }}
      >
        <div className="rd-body">
          <label className="rd-field">
            Team member or role preset
            <select
              autoFocus
              aria-label="Team member or role preset"
              value={stale ? '' : selected.id}
              onChange={(e) => {
                const choice = choices.find((c) => c.id === e.target.value)
                if (choice) {
                  select(choice)
                  confirm('')
                }
              }}
            >
              {stale && (
                <option value="" disabled>
                  Choose a role again
                </option>
              )}
              {[true, false].map((saved) => {
                const group = choices.filter((c) => c.saved === saved)
                return (
                  group.length > 0 && (
                    <optgroup key={String(saved)} label={saved ? 'Saved' : 'Built in'}>
                      {group.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} · {c.member.role}
                        </option>
                      ))}
                    </optgroup>
                  )
                )
              })}
            </select>
          </label>
          {stale ? (
            <p className="rd-warn" role="alert">
              This preset changed or was removed. Choose a role again.
            </p>
          ) : (
            <>
              <section className="rd-box" aria-label="Role preview">
                <div>
                  <div className="rd-muted">{selected.label}</div>
                  <strong>{values.role}</strong>
                </div>
                <dl>
                  <dt>Agent name</dt>
                  <dd>{values.name}</dd>
                  {!p.demo && (
                    <>
                      <dt>Model</dt>
                      <dd>
                        {chooseModel
                          ? 'Choose in draft'
                          : model ||
                            defaultLabel(accountDefault, roleModel(p, { lead })) +
                              (effective.model ? ' · ' + effective.model : '')}
                      </dd>
                      <dt>Reasoning</dt>
                      <dd className={hold ? 'rd-warn' : undefined}>
                        {chooseModel
                          ? 'Default for selected model'
                          : hold
                            ? 'Next turn on hold. ' + hold
                            : managed
                              ? 'Role effort policy · ' + effective.effort
                              : effort || 'Default' + (effective.effort ? ' · ' + effective.effort : '')}
                      </dd>
                    </>
                  )}
                </dl>
                {warning && (
                  <p className="rd-box rd-callout" role="status">
                    {warning}
                  </p>
                )}
                <div>
                  <div className="rd-name">Custom instructions</div>
                  <p className="rd-copy">{values.instructions || 'None'}</p>
                </div>
              </section>
              <p className="rd-muted">
                {p.demo
                  ? 'Appearance and team lead stay as set. Demo agents do not use model settings.'
                  : 'Appearance, team lead and checkout stay as set.'}{' '}
                You can edit the draft before creating the agent.
              </p>
              {needsConfirmation && (
                <label className="rd-check">
                  <input
                    type="checkbox"
                    checked={confirmed === review}
                    onChange={(e) => confirm(e.target.checked ? review : '')}
                  />
                  {replacing ? replacement : fallback}
                </label>
              )}
            </>
          )}
        </div>
        <div className="rd-foot">
          <button type="button" className="rd-btn" onClick={back}>
            <ArrowLeft size={14} /> Back to draft
          </button>
          <span className="rd-fill" />
          <button
            type="button"
            className="rd-primary"
            disabled={busy || stale || (needsConfirmation && confirmed !== review)}
            onClick={() => apply(values)}
          >
            <Check size={15} /> Apply role
          </button>
        </div>
      </div>
    </>
  )
}
