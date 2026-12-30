import { noCheckout, withoutCheckout } from '../../server/agent-modules.mjs'
import { ModuleSummary } from '../teams/ModuleSummary'
import { RoleAccountAdvice } from '../teams/RoleAccountAdvice'
import { useMemo, useState } from 'react'
import { ArrowLeft, Check, Library } from 'lucide-react'
import { resolveTurnPlan, roleModel } from '../../server/turn-settings.mjs'
import { useLocalText } from '../localDrafts'
import { uniqueById } from '../records'
import { readPresets, resolveNames, roleFields, starters, type Preset, type Role } from '../teams/presets.mjs'
import type { Project, Snapshot } from '../types'
import { usePanel } from './context'
import './role-picker.css'

export type RoleDraft = Pick<Role, 'name' | 'role' | 'model' | 'effort' | 'instructions' | 'modules'>
type RoleSelection = RoleDraft & { isolated: boolean }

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

function option(preset: Preset, index: number, saved: boolean) {
  const member = preset.members[index]
  return {
    id: JSON.stringify([preset.id, index]),
    label: preset.name + ' · ' + member.name,
    member,
    group: saved ? 'Saved' : 'Built in',
  }
}

// Reuse the same portable fields as a saved role. Project identity belongs to
// the picker only, so changing projects invalidates an open selection.
function projectRoles(p: Project) {
  return uniqueById(p.workers)
    .filter(
      (w) =>
        !w.archived &&
        !w.threadAccountMismatch &&
        (!w.provider || w.provider === 'codex') &&
        w.role?.trim() &&
        w.name?.trim(),
    )
    .map((w) => ({
      id: JSON.stringify(['agent', p.id, p.cwd, w.id]),
      group: 'This project',
      label: w.name,
      member: roleFields(w, null),
    }))
}

export function RolePicker({
  initial,
  draft,
  allowCheckout,
  accountId,
  lead,
  accountDefault,
  apply,
  back,
}: {
  initial?: Preset
  draft: RoleSelection
  allowCheckout: boolean
  accountId?: string
  lead?: boolean
  accountDefault?: boolean
  apply: (values: RoleSelection) => void
  back: () => void
}) {
  const { p, snapshot, busy } = usePanel()
  const { text } = useLocalText(p.demo ? 'relay:teams:v1:demo' : 'relay:teams:v1')
  const saved = useMemo(() => readPresets(text, true), [text])
  const choices = [
    ...saved.flatMap((preset) => preset.members.map((_, i) => option(preset, i, true))),
    ...projectRoles(p),
    ...starters.flatMap((preset) => preset.members.map((_, i) => option(preset, i, false))),
  ]
  // A cross-tab save can replace a member at the same index. Require a
  // fresh selection instead of silently applying that member's replacement.
  const [selected, select] = useState(() => (initial ? option(initial, 0, true) : choices[0]))
  const current = choices.find((c) => c.id === selected.id)
  const stale = JSON.stringify(current) !== JSON.stringify(selected)
  const { member } = selected
  const [useCheckout, setUseCheckout] = useState(false)
  const differs =
    !p.noRepository &&
    !noCheckout(member) &&
    !noCheckout(draft) &&
    !p.demo &&
    allowCheckout &&
    typeof member.isolated === 'boolean' &&
    member.isolated !== draft.isolated
  const { model, effort, warning, chooseModel } = roleSettings(member, p, snapshot, accountDefault, lead)
  const { settings: effective, hold } = resolveTurnPlan(p, { model, effort, accountId, lead }, snapshot)
  const managed = p.effortPolicy && p.effortPolicy !== 'off'
  // A plain role supplies no access policy. Applying one should never
  // silently discard a sandbox or skills already chosen in this draft.
  const keepModules = !!draft.modules && !member.modules
  const values: RoleSelection = {
    name: draft.name.trim()
      ? draft.name
      : resolveNames([{ ...member, name: member.name.replace(/[\r\n]+/g, ' ') }], p.workers)[0].name,
    role: member.role.replace(/[\r\n]+/g, ' '),
    modules: p.noRepository
      ? withoutCheckout(member.modules ?? draft.modules)
      : (member.modules ?? draft.modules),
    instructions: member.instructions.replace(/\r\n?/g, '\n'),
    model,
    effort,
    isolated: differs && useCheckout ? !!member.isolated : draft.isolated,
  }
  const replacing =
    (!!draft.modules && JSON.stringify(draft.modules) !== JSON.stringify(values.modules)) ||
    (['role', 'instructions', 'model', 'effort'] as const).some(
      (key) => draft[key] && draft[key] !== values[key],
    )
  const [confirmed, confirm] = useState('')
  const review = JSON.stringify([selected.id, values, effective, warning, accountDefault])
  const replacement = member.modules
    ? 'Replace my role and settings, including skills, tools and sandbox.'
    : p.demo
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
                  setUseCheckout(false)
                  confirm('')
                }
              }}
            >
              {stale && (
                <option value="" disabled>
                  Choose a role again
                </option>
              )}
              {['Saved', 'This project', 'Built in'].map((label) => {
                const group = choices.filter((c) => c.group === label)
                return (
                  group.length > 0 && (
                    <optgroup key={label} label={label}>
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
              {selected.group === 'This project'
                ? 'This agent changed or is unavailable. Choose a role again.'
                : 'This preset changed or was removed. Choose a role again.'}
            </p>
          ) : (
            <>
              {selected.group === 'This project' && (
                <p className="rd-muted">
                  Reuse this agent’s role, instructions and settings in a fresh conversation. Chat history and
                  assignments stay with the original agent.
                </p>
              )}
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
                <RoleAccountAdvice
                  p={p}
                  snapshot={snapshot}
                  preview
                  draft={{ lead, accountId, model: member.model, effort: member.effort }}
                />
                {warning && (
                  <p className="rd-box rd-callout" role="status">
                    {warning}
                  </p>
                )}
                <div>
                  <div className="rd-name">Custom instructions</div>
                  <p className="rd-copy">{values.instructions || 'None'}</p>
                </div>
                {keepModules && <div className="rd-name">Keeping your draft’s skills, tools and sandbox</div>}
                <ModuleSummary modules={values.modules} />
              </section>
              {differs && (
                <label className="rd-field">
                  Checkout
                  <select
                    aria-label="Checkout preference"
                    value={useCheckout ? 'preset' : 'draft'}
                    onChange={(e) => setUseCheckout(e.target.value === 'preset')}
                  >
                    <option value="draft">
                      Keep draft · {draft.isolated ? 'New isolated worktree' : 'Shared checkout'}
                    </option>
                    <option value="preset">
                      Use preset · {member.isolated ? 'New isolated worktree' : 'Shared checkout'}
                    </option>
                  </select>
                  {useCheckout && (
                    <span className="rd-muted">
                      {member.isolated
                        ? 'Starts from the latest commit. Uncommitted changes stay in the shared checkout.'
                        : 'This agent will work in your shared checkout, including uncommitted changes.'}
                    </span>
                  )}
                </label>
              )}
              <p className="rd-muted">
                {p.demo
                  ? 'Team permissions stay as set. Demo agents do not use model settings.'
                  : 'Account and team permissions stay as set.'}{' '}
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
