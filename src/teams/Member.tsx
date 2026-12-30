import { noCheckout, withoutCheckout } from '../../server/agent-modules.mjs'
import { ModuleSummary } from './ModuleSummary'
import type { ReactNode } from 'react'
import { Crown, GitBranch } from 'lucide-react'
import { Avatar } from '../Avatar'
import { resolveTurnPlan, roleModel } from '../../server/turn-settings.mjs'
import type { DetailProps } from '../types'
import { hasAccountPool, roleAccount, roleSettings, type DraftRole } from './presets.mjs'

export type Destination = Pick<DetailProps, 'p' | 'snapshot'>

function defaults({ p, snapshot }: Destination, member: DraftRole, preview: boolean) {
  // The library and template editor are portable. Only the creation preview
  // can select a destination account or resolve overrides against its catalog.
  const catalog = !preview && snapshot?.accounts ? { ...snapshot, accounts: undefined } : snapshot
  const scoped = hasAccountPool(catalog) || member.accountId !== undefined
  const source = scoped ? roleAccount(member, p, catalog) : catalog
  const models = source?.models ?? []
  const inherited = roleSettings({ ...member, model: '', effort: '' }, p, catalog)
  const accountDefault = scoped && member.accountId !== 'default' && (!p.model || inherited.model !== p.model)
  const selected = member.model ? roleSettings({ ...member, effort: '' }, p, catalog) : inherited
  const model = models.find((m) => m.id === selected.model)
  const efforts = model?.efforts ?? []
  return { models, projectModel: inherited.model, model, efforts, effort: selected.effort, accountDefault }
}

export function MemberSummary({
  member,
  p,
  snapshot,
  portable,
  compact,
  actions,
  account,
  children,
}: Destination & {
  member: DraftRole
  portable?: boolean
  compact?: boolean
  actions?: ReactNode
  account?: ReactNode
  children?: ReactNode
}) {
  const { model, projectModel, effort } = defaults({ p, snapshot }, member, !!account)
  const plan =
    !portable && !p.demo && p.effortPolicy && p.effortPolicy !== 'off'
      ? resolveTurnPlan(p, { ...member, model: member.model.trim(), effort: member.effort.trim() }, snapshot)
      : undefined
  const reasoning = plan ? plan.settings.effort : member.effort || effort
  const defaultsOnly =
    compact &&
    !member.model &&
    !member.effort &&
    member.isolated === null &&
    !p.isolated &&
    !plan &&
    !hasAccountPool(snapshot) &&
    member.accountId === undefined
  return (
    <div className="rt-member">
      <Avatar skin={member.skin} size={37} />
      <div className="rd-stack rd-tight">
        <div className="rd-inline rd-wrap rt-member-head">
          <strong>{member.name}</strong>
          {member.lead && (
            <span className="rt-lead">
              <Crown size={13} /> Lead
            </span>
          )}
          <span className="rt-purpose">{member.role}</span>
          {actions && <span className="rd-inline rd-wrap rt-actions">{actions}</span>}
        </div>
        {(!compact || member.provider === 'claude') && member.instructions && (
          <p className="rd-copy">{member.instructions}</p>
        )}
        <ModuleSummary modules={member.modules} />
        {member.provider === 'claude' && !p.demo ? (
          <div className="rd-inline rd-muted rd-wrap rt-runtime">
            {account}
            <TextSettings member={member} />
          </div>
        ) : portable ? (
          <div className="rd-inline rd-muted rd-wrap rt-runtime">
            {!noCheckout(member) && (
              <>
                <GitBranch size={13} />
                <span>
                  {member.isolated === null
                    ? 'Project checkout default'
                    : member.isolated
                      ? 'New worktree'
                      : 'Shared checkout'}
                </span>
              </>
            )}
            <span>· {member.model || 'Default model'}</span>
            <span>· {member.effort || 'Default'} reasoning</span>
          </div>
        ) : (
          !p.demo && (
            <div className={'rd-inline rd-muted rd-wrap rt-runtime' + (defaultsOnly ? ' rt-defaults' : '')}>
              {account}
              {!noCheckout(member) && (
                <>
                  <GitBranch size={13} />
                  <span>{(member.isolated ?? p.isolated) ? 'New worktree' : 'Shared checkout'}</span>
                  <span>·</span>
                </>
              )}
              <span>{model?.name || member.model || projectModel || 'Codex default'}</span>
              {reasoning && (
                <span>
                  · {reasoning} reasoning{plan && ' · Role effort policy'}
                </span>
              )}
              {plan?.hold && <span className="rd-warn">Next turn on hold. {plan.hold}</span>}
            </div>
          )
        )}
        {children}
      </div>
    </div>
  )
}

function TextSettings({ member }: { member: DraftRole }) {
  return (
    <span className="rd-muted">
      Text only · {member.model} · {member.effort} effort
      <br />
      Independent assignments receive the shared brief and required decisions. For file edits, open Propose
      code changes in a fresh thread. No direct checkout, delegation or automatic updates. Share a selected
      excerpt from a review receipt. A restart requires a new agent. Remote access is unverified. API charges
      may apply.
    </span>
  )
}

export function MemberFields({
  member,
  p,
  snapshot,
  onChange,
  account,
  otherLead,
}: Destination & {
  member: DraftRole
  onChange: (member: DraftRole) => void
  account?: ReactNode
  otherLead?: string
}) {
  const { models, model, projectModel, efforts, effort, accountDefault } = defaults(
    { p, snapshot },
    member,
    !!account,
  )
  const patch = (change: Partial<DraftRole>) => onChange({ ...member, ...change })
  return (
    <div className="rd-stack rt-fields">
      <div className="rd-inline rt-identity">
        <label className="rd-field rd-fill">
          Agent name
          <input
            required
            autoComplete="off"
            placeholder="e.g. Nova"
            data-member-field="name"
            value={member.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <div className="rd-field">
          Avatar
          <div className="rd-avatars" role="group" aria-label="Avatar">
            {Array.from({ length: 6 }, (_, skin) => (
              <button
                key={skin}
                type="button"
                aria-label={'Avatar ' + (skin + 1)}
                aria-pressed={member.skin % 6 === skin}
                onClick={() => patch({ skin })}
              >
                <Avatar skin={skin} size={28} />
              </button>
            ))}
          </div>
        </div>
      </div>
      <label className="rd-field">
        Role or purpose
        <input
          required
          data-member-field="role"
          value={member.role}
          placeholder="e.g. Review changes for regressions"
          onChange={(e) => patch({ role: e.target.value })}
        />
      </label>
      <ModuleSummary modules={member.modules} />
      <label className="rd-field">
        Custom instructions
        <textarea
          rows={3}
          value={member.instructions}
          placeholder="How should this agent approach each assignment?"
          onChange={(e) => patch({ instructions: e.target.value })}
        />
      </label>
      {member.provider !== 'claude' && (
        <div className="rd-inline rd-wrap">
          <label className="rd-check">
            <input
              type="checkbox"
              checked={member.lead}
              onChange={(e) => patch({ lead: e.target.checked })}
            />
            <Crown size={15} /> Team lead
          </label>
          <span className="rd-muted">
            {otherLead
              ? 'This agent would replace ' + otherLead + ' as lead.'
              : 'Leads can delegate to teammates.'}
          </span>
        </div>
      )}
      {!p.demo &&
        (member.provider === 'claude' ? (
          <>
            {account}
            <TextSettings member={member} />
          </>
        ) : (
          <>
            {account}
            <div className="rd-pair">
              <label className="rd-field">
                Model
                <select
                  aria-label="Model"
                  value={member.model}
                  onChange={(e) => patch({ model: e.target.value, effort: '' })}
                >
                  <option value="">
                    {roleModel(p, member)
                      ? 'Role default'
                      : accountDefault
                        ? 'Account default'
                        : 'Project default'}
                    {projectModel && ' · ' + projectModel}
                  </option>
                  {member.model && !model && (
                    <option value={member.model}>{member.model} · unavailable</option>
                  )}
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name || m.id}
                    </option>
                  ))}
                </select>
              </label>
              <label className="rd-field">
                Reasoning effort
                <select
                  aria-label="Reasoning effort"
                  value={member.effort}
                  onChange={(e) => patch({ effort: e.target.value })}
                >
                  <option value="">Default{effort && ' · ' + effort}</option>
                  {member.effort && !efforts.includes(member.effort) && (
                    <option value={member.effort}>{member.effort} · unavailable</option>
                  )}
                  {efforts.map((value) => (
                    <option key={value} value={value}>
                      {value === 'xhigh' ? 'Extra high' : value.charAt(0).toUpperCase() + value.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!models.length && (
              <span className="rd-muted">Connect to Codex to choose models and reasoning effort.</span>
            )}
            {!p.noRepository && (
              <label className="rd-field">
                Checkout
                <select
                  aria-label="Checkout"
                  value={
                    noCheckout(member)
                      ? 'none'
                      : member.isolated === null
                        ? ''
                        : member.isolated
                          ? 'isolated'
                          : 'shared'
                  }
                  onChange={(e) => {
                    const value = e.target.value
                    patch({
                      isolated: value ? value === 'isolated' : null,
                      ...(value === 'none'
                        ? { modules: withoutCheckout(member.modules) }
                        : noCheckout(member) && member.modules
                          ? {
                              modules: {
                                ...member.modules,
                                sandbox: 'read-only',
                                tools: member.modules.tools.filter((t) => t !== 'web_search'),
                              },
                            }
                          : {}),
                    })
                  }}
                >
                  <option value="">
                    Project default · {p.isolated ? 'New worktree' : 'Shared checkout'}
                  </option>
                  <option value="none">No checkout</option>
                  <option value="shared">Shared checkout</option>
                  <option value="isolated">New isolated Git worktree</option>
                </select>
              </label>
            )}
          </>
        ))}
    </div>
  )
}
