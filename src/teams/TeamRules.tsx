import { useId, useState, type RefObject } from 'react'
import { ArrowRight, ArrowUp, Check, ChevronDown, Plus, Trash2, Workflow } from 'lucide-react'
import type { DetailProps } from '../types'
import { RuleTitleFilter } from '../RuleTitleFilter'
import { ruleAccountsMatch } from '../../server/completion-address.mjs'
import type { Preset, Role, TemplateRule } from './presets.mjs'
import type { Row } from './batch.mjs'
import type { Connection, teamConnections } from './teamConnections'
import { ConnectionMap } from './ConnectionMap'

type Preview = Pick<DetailProps, 'open'> &
  ReturnType<typeof teamConnections> & {
    rows: Row[]
    stale: boolean
    next?: { primary: RefObject<HTMLButtonElement | null>; skip: 'Open Map' | 'Done' }
    review: () => void
  }
type RuleList = { preset: Preset; preview?: Preview }

type StarterProps = {
  rows: Row[]
  suggested?: TemplateRule
  details: boolean
  selected?: TemplateRule
  choose: (rule?: TemplateRule) => void
}

export function StarterConnection({ rows, suggested, selected, choose, details }: StarterProps) {
  const hint = useId()
  const key = ({ from, to }: TemplateRule) => from + '-' + to
  const pairs = rows.flatMap(({ slot: from }) =>
    rows
      .filter(({ slot }) => slot !== from)
      .map(({ slot: to }) =>
        from === suggested?.from && to === suggested.to ? suggested : draftRule(from, to),
      ),
  )
  const agent = (slot: number) => rows.find((r) => r.slot === slot)!.member.name
  return (
    <section className="rd-box rt-starter-connection" aria-label="Completion rules">
      <label className="rd-inline rd-wrap">
        <Workflow size={16} aria-hidden />
        <strong>Optional connection</strong>
        <select
          aria-describedby={hint}
          value={selected ? key(selected) : ''}
          onChange={(e) => choose(pairs.find((pair) => key(pair) === e.target.value))}
        >
          {pairs.map((pair) => (
            <option key={key(pair)} value={key(pair)}>
              {agent(pair.from)} → {agent(pair.to)}
            </option>
          ))}
          <option value="">No connection</option>
        </select>
      </label>
      <div id={hint} role="status" className="rd-stack rd-tight">
        {selected ? (
          <>
            <p>
              When <bdi>{agent(selected.from)}</bdi> finishes a task, <bdi>{agent(selected.to)}</bdi> gets the
              title{selected.note ? ' and a note' : ''} with their next assignment.
            </p>
            <p className="rd-muted">
              After creation, review and save or skip the rule. Final reports are off by default.
            </p>
            {details && selected.note && <p className="rd-copy">{selected.note}</p>}
          </>
        ) : (
          <p className="rd-muted">Create the team without a rule. You can connect agents later on the Map.</p>
        )}
      </div>
    </section>
  )
}

function name(members: Role[], slot: number) {
  return members[slot].name.trim() || 'Agent ' + (slot + 1)
}

type RuleSummaryProps = {
  rule: Pick<TemplateRule, 'includeResult' | 'defer' | 'titleContains' | 'note'>
  fromName: string
  toName: string
}

export function RuleSummary({ rule, fromName, toName }: RuleSummaryProps) {
  return (
    <div className="rd-stack rd-tight">
      <strong>
        <bdi>{fromName}</bdi>
        <ArrowRight size={14} aria-label="to" />
        <bdi>{toName}</bdi>
      </strong>
      <div className="rd-muted">
        {rule.includeResult ? 'Task title and final report' : 'Task title'} ·{' '}
        {rule.defer ? 'Next assignment' : 'As soon as possible'}
      </div>
      {rule.titleContains && (
        <span>
          Title contains “<bdi>{rule.titleContains}</bdi>”
        </span>
      )}
      {rule.note && <p dir="auto">{rule.note}</p>}
    </div>
  )
}

function RuleLine({ link, preset, preview }: RuleList & { link: Connection }) {
  const { from, to, rule, current, skipped } = link
  const row = (slot: number) => preview?.rows.find((r) => r.slot === slot)
  const shown = current ?? rule
  const single = preview?.suggestions.length === 1 && preview.suggestions[0].data
  const primary =
    single && single.from === from?.id && single.to === to?.id ? preview.next?.primary : undefined
  return (
    <div className="rt-rule">
      <RuleSummary
        rule={shown}
        fromName={from?.name || row(rule.from)?.member.name || name(preset.members, rule.from)}
        toName={to?.name || row(rule.to)?.member.name || name(preset.members, rule.to)}
      />
      {skipped ? (
        <span className="rd-muted">Agent skipped</span>
      ) : (
        preview?.ready &&
        (current ? (
          <span className="rd-inline">
            {!ruleAccountsMatch(current, from, to) ? (
              'Review accounts'
            ) : current.paused ? (
              'Rule paused'
            ) : (
              <>
                <Check size={15} /> Rule active
              </>
            )}
          </span>
        ) : from && to && from.id !== to.id && !preview.stale ? (
          <button
            ref={primary}
            className={primary ? 'rd-primary' : 'rd-btn rd-mini'}
            aria-description={from.name + ' to ' + to.name}
            type="button"
            onClick={() =>
              preview.open({
                kind: 'templateRule',
                worker: from.id,
                source: to.id,
                ruleSuggestion: {
                  titleContains: rule.titleContains,
                  note: rule.note,
                  includeResult: rule.includeResult,
                  defer: rule.defer,
                },
              })
            }
          >
            Review rule
          </button>
        ) : (
          <span className="rd-muted">Needs a current template and two confirmed agents.</span>
        ))
      )}
    </div>
  )
}

export function TeamRules({ preset, preview }: RuleList) {
  const [details, setDetails] = useState(false)
  if (
    preview &&
    !preview.stale &&
    preset.kind === 'team' &&
    preview.rows.every((r) => r.result.status === 'pending')
  ) {
    const skipped = preview.links.filter((link) => link.skipped).length
    return (
      <section aria-label="Completion rules">
        <ConnectionMap preset={preset} rows={preview.rows} />
        {!!preview.links.length && (
          <>
            <div className="rd-inline rd-wrap rt-flow-notice">
              <span className="rd-muted rd-fill">
                Rules stay off until you review and save them after creating the agents.
              </span>
              <button
                type="button"
                className="rd-link"
                aria-expanded={details}
                onClick={() => setDetails(!details)}
              >
                Rule details{skipped ? ' · ' + skipped + ' skipped' : ''}
                <ChevronDown size={14} />
              </button>
            </div>
            {details &&
              preview.links.map((link) => (
                <RuleLine
                  key={link.rule.from + '-' + link.rule.to}
                  link={link}
                  preset={preset}
                  preview={preview}
                />
              ))}
          </>
        )}
      </section>
    )
  }
  if (!preset.rules?.length) return null
  return (
    <section className="rt-rules" aria-label="Completion rules">
      <h4 className="rd-inline">
        <Workflow size={15} aria-hidden />
        {preset.id === 'trio' && preview ? 'Automatic updates' : 'Completion rules · ' + preset.rules.length}
      </h4>
      {!preview?.ready ? (
        <p className="rd-muted">
          Review each connection after creating the agents. Rules stay off until you save them.
        </p>
      ) : preview.next ? (
        <p className="rd-muted">
          {preview.suggestions.length === 1
            ? 'Review and save this rule to turn on updates, or skip it with '
            : 'Save rules for automatic updates, or skip them with '}
          {preview.next.skip}.
        </p>
      ) : preset.id === 'trio' && preview.links[0]?.current ? (
        <p className="rd-muted">Saving a rule sends no message. Updates follow completed tasks.</p>
      ) : null}
      {preview?.next && preview.suggestions.length > 1 && (
        <button
          type="button"
          ref={preview.next.primary}
          className="rd-primary rt-review-all"
          onClick={preview.review}
        >
          <Workflow size={15} /> Review {preview.suggestions.length} rules
        </button>
      )}
      {(preview?.links ?? preset.rules.map((rule) => ({ rule }))).map((link) => (
        <RuleLine key={link.rule.from + '-' + link.rule.to} link={link} preset={preset} preview={preview} />
      ))}
    </section>
  )
}

type Editor = {
  preset: Preset
  index: number
  jump?: { to: number; back: () => void }
  update: (rules: TemplateRule[]) => void
}

export function draftRule(from: number, to: number): TemplateRule {
  return { from, to, note: '', includeResult: false, defer: true }
}

export function MemberRules({ preset, index, update, jump }: Editor) {
  const { members, rules = [] } = preset
  if (members.length < 2) return null
  const outgoing = rules.filter((r) => r.from === index)
  const choices = members.map((_, i) => i).filter((i) => i !== index && !outgoing.some((r) => r.to === i))
  function patch(target: TemplateRule, fields: Partial<TemplateRule>) {
    update(rules.map((r) => (r === target ? { ...r, ...fields } : r)))
  }
  return (
    <section className="rt-rules rd-stack rd-tight" aria-label="Outgoing completion rules">
      <h4 className="rd-inline">
        <Workflow size={15} /> On task completion
      </h4>
      {outgoing.map((r) => (
        <div
          key={r.to}
          className="rd-box rd-outline"
          role="group"
          aria-label={'Rule from ' + name(members, index) + ' to ' + name(members, r.to)}
          data-recipient={r.to}
          tabIndex={-1}
        >
          <div className="rd-inline rd-wrap">
            <strong className="rd-fill">
              Notify <bdi>{name(members, r.to)}</bdi>{' '}
              <span className="rd-muted">
                from <bdi>{name(members, index)}</bdi>
              </span>
            </strong>
            <button
              className="rd-link"
              type="button"
              aria-label={'Remove rule to ' + name(members, r.to)}
              onClick={() => update(rules.filter((rule) => rule !== r))}
            >
              <Trash2 size={14} /> Remove
            </button>
          </div>
          <RuleTitleFilter value={r.titleContains} update={(titleContains) => patch(r, { titleContains })} />
          <label className="rd-field">
            Note to recipient
            <textarea
              rows={2}
              maxLength={500}
              value={r.note}
              onChange={(e) => patch(r, { note: e.target.value })}
            />
          </label>
          <label className="rd-check">
            <input
              type="checkbox"
              checked={r.includeResult}
              onChange={(e) => patch(r, { includeResult: e.target.checked })}
            />
            Include the final report
          </label>
          <label className="rd-check">
            <input
              type="checkbox"
              checked={r.defer}
              onChange={(e) => patch(r, { defer: e.target.checked })}
            />
            Wait for the next assignment
          </label>
          {jump?.to === r.to && (
            <button type="button" className="rd-link" onClick={jump.back}>
              <ArrowUp size={14} /> Back to connections
            </button>
          )}
        </div>
      ))}
      {!!choices.length && (
        <label className="rd-inline">
          <Plus size={15} />
          <select
            value=""
            aria-label="Add completion rule to agent"
            onChange={(e) => {
              if (!e.target.value) return
              update([...rules, draftRule(index, Number(e.target.value))])
            }}
          >
            <option value="" disabled>
              Add a recipient…
            </option>
            {choices.map((i) => (
              <option key={i} value={i}>
                {name(members, i)}
              </option>
            ))}
          </select>
        </label>
      )}
      <p className="rd-muted">Removing this agent also removes its connections from the template.</p>
    </section>
  )
}
