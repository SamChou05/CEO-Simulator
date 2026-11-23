import { useMemo, useState } from 'react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { accountPattern } from '../../server/accounts/routing.mjs'
import { validTitleFilter } from '../../server/completion-text.mjs'
import { useLocalText, readLocalText } from '../localDrafts'
import { mapRules } from '../office/mapRules'
import { uniqueById } from '../records'
import { address, ruleParticipants, type RuleParty } from '../ruleParticipants'
import type { Account, CompletionRuleCreate, Project, Worker } from '../types'
import { turnAccount } from '../work/threadAccount'
import { colors, type Hue } from '../workspaceColors'

// Local drafts carry no task content, profile labels, thread IDs or saved rule
// authority. Rebuild the exact wire fields from the current project on review.
export type Branch = {
  from: string
  to: string
  fromAccount: string
  toAccount: string
  note: string
  titleContains: string | null
  includeResult: boolean
  defer: boolean
  color?: Hue
}
export type Draft = { id: string; name: string; branches: Branch[] }
export type Person = RuleParty & { worker: Worker; id: string; accountId: string }
export const direction = ({ from, to }: Pick<Branch, 'from' | 'to'>) => JSON.stringify([from, to])
export const branchTitle = (r: Branch) =>
  r.titleContains === null
    ? 'Every task'
    : r.titleContains.trim()
      ? '“' + r.titleContains.trim() + '”'
      : 'Enter title'
export const ruleCount = (n: number) => n + (n === 1 ? ' rule' : ' rules')

export function newBranch(from: Person, to: Person): Branch {
  return {
    from: from.id,
    to: to.id,
    fromAccount: from.accountId,
    toAccount: to.accountId,
    note: '',
    titleContains: null,
    includeResult: false,
    defer: true,
  }
}

function validBranch(b: Branch) {
  return (
    identifier(b?.from) &&
    identifier(b.to) &&
    b.from !== b.to &&
    [b.fromAccount, b.toAccount].every((id) => typeof id === 'string' && accountPattern.test(id)) &&
    typeof b.note === 'string' &&
    b.note.length <= 500 &&
    (b.titleContains === null || (typeof b.titleContains === 'string' && b.titleContains.length <= 100)) &&
    typeof b.includeResult === 'boolean' &&
    typeof b.defer === 'boolean' &&
    (b.color === undefined || (typeof b.color === 'string' && Object.hasOwn(colors, b.color)))
  )
}

// A missing title condition must never become an unrestricted automatic rule.
export function parseDrafts(text: string): Draft[] | undefined {
  try {
    const rows: Draft[] = JSON.parse(text || '[]')
    if (!Array.isArray(rows) || uniqueById(rows).length !== rows.length) return
    for (const d of rows) {
      if (
        !identifier(d.id) ||
        typeof d.name !== 'string' ||
        !d.name.trim() ||
        d.name.length > 60 ||
        !Array.isArray(d.branches) ||
        !d.branches.every(validBranch) ||
        new Set(d.branches.map(direction)).size !== d.branches.length
      )
        return
    }
    return rows
  } catch {
    // Leave an unreadable collection intact.
  }
}

const initial: Draft = { id: 'initial', name: 'Untitled draft', branches: [] }
export function useBranchDrafts(p: Project) {
  const storage = 'relay:branch-drafts:v1:' + JSON.stringify([p.id, !!p.demo])
  const { text, temporary, updateText } = useLocalText(storage)
  const rows = useMemo(() => parseDrafts(text), [text])
  const drafts = rows?.length ? rows : [initial]
  const [id, choose] = useState(drafts[0].id)
  const current = drafts.find((d) => d.id === id) ?? drafts[0]
  const unchanged = () => !!rows && readLocalText(storage) === text
  function write(next?: Draft) {
    if (!rows) return
    const others = rows.filter((d) => d.id !== (next?.id ?? current.id))
    const list = next ? [next, ...others] : others
    updateText((latest) => (latest !== text ? latest : list.length ? JSON.stringify(list) : ''))
    choose(list[0]?.id ?? initial.id)
  }
  return { current, drafts, choose, write, unchanged, temporary, invalid: !rows }
}

export function branchRoster(p: Project, accounts?: Account[]) {
  const parties = ruleParticipants(p, accounts && { accounts, projects: [p], online: false })
  const people = new Map<string, Person>()
  for (const worker of uniqueById(p.workers)) {
    const party = parties.get(worker.id)
    const accountId = worker.accountId ?? 'default'
    if (!party || !identifier(worker.id) || !accountPattern.test(accountId)) continue
    if (!p.demo && accounts) {
      const { profile } = turnAccount(worker, accounts)
      if (!profile || profile.accountChanged || profile.defaultHomeChanged) continue
    }
    people.set(worker.id, { ...party, worker, id: worker.id, accountId })
  }
  const existing = new Map(
    mapRules(p)
      .filter((r) => r.rule)
      .map((r) => [direction(r.rule), r]),
  )
  return { people, existing }
}

export type Roster = ReturnType<typeof branchRoster>
export type ReviewRow = { from: RuleParty; to: RuleParty; data: CompletionRuleCreate }

export function changedAddress({ people }: Roster, b: Branch) {
  return people.get(b.from)?.accountId !== b.fromAccount || people.get(b.to)?.accountId !== b.toAccount
}

export function branchProblem(roster: Roster, b: Branch) {
  if (changedAddress(roster, b)) return 'Agent or account changed'
  if (roster.existing.has(direction(b))) return 'Existing rule'
  if (b.titleContains !== null && !validTitleFilter(b.titleContains)) return 'Enter a title phrase'
  if (!validBranch(b) || /[\ud800-\udfff]/u.test(b.note)) return 'Check the note'
}

function reviewParty({ name, role, account, skin }: Person) {
  return { name, role, account, skin }
}

export function reviewRows(roster: Roster, branches: Branch[]): ReviewRow[] {
  const result: ReviewRow[] = []
  for (const b of branches) {
    if (branchProblem(roster, b)) continue
    const from = roster.people.get(b.from)!
    const to = roster.people.get(b.to)!
    result.push({
      from: reviewParty(from),
      to: reviewParty(to),
      data: {
        ...address(from.worker, to.worker),
        expectedRule: null,
        titleContains: b.titleContains?.trim() ?? null,
        includeResult: b.includeResult,
        note: b.note.trim(),
        defer: b.defer,
      },
    })
  }
  return result
}
