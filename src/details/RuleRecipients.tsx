import { ChevronRight, UsersRound } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Avatar } from '../Avatar'
import { useSavedGroups, validMembers, type Group } from '../office/mapGroupStore'
import { ruleParticipants, type RuleParty } from '../ruleParticipants'
import { unique } from '../records'
import { turnAccounts } from '../TurnSettings'
import { turnAccount } from '../work/threadAccount'
import type { Worker } from '../types'
import { usePanel } from './context'
import './rule-recipient-group.css'

type Entry = { id: string; party: RuleParty; account: string }
// The batch limit counts both the sender and the initial recipient.
const maxExtra = 98

function unavailable(roster: Map<string, Worker | undefined>, id: string, party?: RuleParty) {
  const worker = roster.get(id)
  if (!worker) return roster.has(id) ? 'Duplicate ID' : 'Missing agent'
  if (worker.archived) return 'Archived'
  if (worker.provider === 'claude') return 'Claude text only'
  if (!party) return 'Check account'
}

export function useRuleRecipients(from: string, to: string, enabled: boolean) {
  const { p, snapshot, busy, foreground } = usePanel()
  const [selected, select] = useState<Entry[]>([])
  const [preview, review] = useState<{ name: string; version: string } | 'changed'>()
  const saved = useSavedGroups(p)
  const { roster, choices, people, taken, available } = useMemo(() => {
    const roster = new Map<string, Worker | undefined>()
    const choices = new Map<string, Entry>()
    const current = enabled && (!snapshot || unique(snapshot.projects, p.id) === p)
    const people = current ? ruleParticipants(p, snapshot) : new Map<string, RuleParty>()
    const profiles = turnAccounts(snapshot)
    const taken = new Set(p.completionRules?.filter((r) => r.from === from).map((r) => r.to))
    if (current) {
      for (const worker of p.workers) {
        roster.set(worker.id, roster.has(worker.id) ? undefined : worker)
        if (!snapshot || p.demo) continue
        const profile = turnAccount(worker, profiles).profile
        if (!profile || profile.accountChanged) people.delete(worker.id)
      }
    }
    const available = people.has(from) && people.has(to)
    if (available) {
      for (const [id, party] of people) {
        if (id === from || id === to || taken.has(id)) continue
        choices.set(id, { id, party, account: roster.get(id)?.accountId ?? 'default' })
      }
    }
    return { roster, choices, people, taken, available }
  }, [enabled, p, snapshot, from, to])
  // A selected profile that disappears must be explicitly chosen again.
  // Never silently narrow a group, including during a roster refresh.
  const [invalid, markInvalid] = useState<Entry[]>([])
  const lost = selected.filter(
    (entry) => invalid.includes(entry) || JSON.stringify(entry) !== JSON.stringify(choices.get(entry.id)),
  )
  if (lost.length !== invalid.length || lost.some((entry) => !invalid.includes(entry))) markInvalid(lost)
  const blocked = !!lost.length || selected.length > maxExtra
  const recipients = blocked ? [] : selected.map((entry) => roster.get(entry.id)!)
  const groups = available ? saved.groups : undefined
  function members(group: Group) {
    if (!validMembers(group.ids)) return
    return group.ids.map((id) => {
      const worker = roster.get(id)
      const party = people.get(id)
      const issue = unavailable(roster, id, party)
      let keep
      if (id === from) keep = 'Sender'
      else if (id === to || selected.some((entry) => entry.id === id)) keep = 'Selected'
      else if (taken.has(id)) keep = 'Existing rule'
      return {
        id,
        name: party?.name ?? worker?.name ?? id,
        account: worker?.accountId ?? 'default',
        party,
        issue,
        keep,
      }
    })
  }
  function choose(name: string) {
    const group = groups?.find((g) => g.name === name)
    review(group && { name, version: JSON.stringify([group.ids, members(group)]) })
  }
  // Never silently replace members during preview. Once accepted these
  // are ordinary individual selections, independent of later group edits.
  const group = preview && preview !== 'changed' && groups?.find((g) => g.name === preview.name)
  const rows = group ? members(group) : undefined
  if (
    preview &&
    preview !== 'changed' &&
    (blocked || !group || preview.version !== JSON.stringify([group.ids, rows]))
  )
    review('changed')
  const additions =
    rows?.flatMap(({ id, keep, issue }) => (!keep && !issue ? (choices.get(id) ?? []) : [])) ?? []
  let warning
  if (preview === 'changed') warning = 'The group or its members changed. Choose the group again.'
  else if (!rows) warning = 'This group has missing or repeated IDs.'
  else if (rows.some((row) => row.issue))
    warning = 'Some members are unavailable. Choose recipients individually.'
  else if (selected.length + additions.length > maxExtra) warning = 'Choose at most 99 recipients per sender.'
  else if (!additions.length) warning = 'No new recipients to add.'
  const canAdd = !!group && !warning && !busy && foreground !== false && !p.activityStale && !p.storageHold
  function add() {
    if (blocked || !canAdd) return
    select([...selected, ...additions])
    review(undefined)
  }
  const picker = {
    groups,
    value: group ? group.name : '',
    choose,
    rows,
    warning,
    count: additions.length,
    canAdd,
    add,
  }
  return { selected, select, choices, lost, blocked, recipients, preview, picker }
}

export function RuleRecipients({ list }: { list: ReturnType<typeof useRuleRecipients> }) {
  const { p } = usePanel()
  const { selected, select, choices, lost, preview, picker } = list
  const { groups, rows, warning, count } = picker
  const input = useRef<HTMLSelectElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const summary = useRef<HTMLElement>(null)
  const [filter, search] = useState('')
  const key = useId()
  const term = filter.toLowerCase().trim()
  useLayoutEffect(() => {
    if (preview) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [preview])
  function finish(apply: boolean) {
    if (apply) picker.add()
    else picker.choose('')
    const target = input.current ?? summary.current
    target?.focus()
  }
  if (!choices.size && !selected.length && !groups?.length && !preview) return null
  // On a phone, bring affected members and warnings into view first.
  const priority = (row: NonNullable<typeof rows>[number]) => (row.issue ? 0 : row.keep ? 2 : 1)
  const ordered = new Map(choices)
  for (const entry of lost) ordered.set(entry.id, entry)
  const visible = Array.from(ordered.values()).filter(
    ({ id, party }) =>
      selected.some((item) => item.id === id) ||
      [party.name, party.role, party.account].some((text) => text.toLowerCase().includes(term)),
  )
  function heading() {
    if (preview)
      return rows
        ? 'Review group · ' + rows.length + (rows.length === 1 ? ' member' : ' members')
        : 'Review group recipients'
    if (!selected.length) return 'Add recipients'
    if (selected.length > 3) return 'Also notify ' + selected.length + ' agents'
    return (
      <span>
        Also notify{' '}
        {selected.map(({ id, party }, index) => (
          <span key={id}>
            {index > 0 && ', '}
            <bdi>{party.name}</bdi>
          </span>
        ))}
      </span>
    )
  }
  return (
    <details
      className="rule-recipients"
      onKeyDown={(event) => {
        if (preview && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          finish(false)
        }
      }}
    >
      <summary ref={summary}>
        <ChevronRight size={14} aria-hidden="true" />
        <UsersRound size={15} aria-hidden="true" />
        {heading()}
      </summary>
      <p className="rd-muted">
        {preview
          ? 'Only new recipients will be added.'
          : 'One rule per recipient. Existing rules stay unchanged.'}
      </p>
      {lost.length > 0 && (
        <p role="alert">
          Remove the changed recipients before saving. Select them again to review their current details.
        </p>
      )}
      {!!groups?.length && (
        <select
          aria-label="Saved Map groups"
          ref={input}
          value={picker.value}
          disabled={!!lost.length && !preview}
          onChange={(event) => picker.choose(event.target.value)}
        >
          <option value="">Choose a saved Map group…</option>
          {groups.map((g) => (
            <option key={g.name} value={g.name}>
              {g.name}
            </option>
          ))}
        </select>
      )}
      {preview && (
        <div ref={panel} className="rule-group-preview">
          {rows && (
            <div className="rd-choices" role="list" aria-label="Group preview" tabIndex={0}>
              {rows
                .slice()
                .sort((a, b) => priority(a) - priority(b))
                .map(({ id, name, party, issue, keep }) => (
                  <div role="listitem" key={id} className="rd-inline" title={id}>
                    <span className="rd-fill">
                      <strong>
                        <bdi>{name}</bdi>
                      </strong>
                      {party && (
                        <span className="rd-muted">
                          <bdi>{party.role}</bdi> · <bdi>{party.account}</bdi>
                        </span>
                      )}
                    </span>
                    <span className={issue ? 'rd-warn' : keep ? 'rd-muted' : 'rule-group-new'}>
                      {issue ?? keep ?? 'New'}
                    </span>
                  </div>
                ))}
            </div>
          )}
          {warning && (
            <span className="rd-warn" role="status">
              {warning}
            </span>
          )}
          <div className="rd-inline rd-space rd-wrap">
            <button type="button" className="rd-link" onClick={() => finish(false)}>
              Cancel preview
            </button>
            {!warning && (
              <button
                type="button"
                className="rd-btn rd-mini"
                disabled={!picker.canAdd}
                onClick={() => finish(true)}
              >
                Add {count} {count === 1 ? 'recipient' : 'recipients'}
              </button>
            )}
          </div>
        </div>
      )}
      {!preview && (choices.size > 5 || !!filter) && (
        <input
          type="search"
          aria-label="Find more recipients"
          placeholder="Filter by name, role or account…"
          value={filter}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.preventDefault()
          }}
          onChange={(e) => search(e.target.value)}
        />
      )}
      {!preview && (
        <div className="rd-choices">
          {visible.map((entry, i) => {
            const { party, id } = entry
            const checked = selected.some((person) => person.id === id)
            return (
              <label className="rd-check" key={id}>
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={!checked && selected.length >= maxExtra}
                  aria-label={'Also notify ' + party.name}
                  aria-describedby={key + i}
                  onChange={(event) =>
                    select(
                      event.target.checked
                        ? [...selected, entry]
                        : selected.filter((person) => person.id !== id),
                    )
                  }
                />
                <Avatar agent={p.workers.find((w) => w.id === id)} size={24} />
                <span id={key + i} className="rd-fill">
                  <strong>
                    <bdi>{party.name}</bdi>
                  </strong>{' '}
                  · <bdi>{party.account}</bdi>
                  <span className="rd-muted">
                    <bdi>{party.role}</bdi>
                  </span>
                  {lost.includes(entry) && <span className="rd-warn">Recipient changed</span>}
                </span>
              </label>
            )
          })}
          {!visible.length && (
            <p className="rd-muted">
              {choices.size ? 'No matching agents.' : 'No additional recipients available.'}
            </p>
          )}
        </div>
      )}
      {selected.length >= maxExtra && (
        <p className="rd-muted">You’ve selected the maximum of 99 recipients.</p>
      )}
    </details>
  )
}
