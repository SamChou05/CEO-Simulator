import { address, ruleParticipants, type RuleParty } from '../ruleParticipants'
import { unique, uniqueById } from '../records'
import type { CompletionRule, CompletionRuleCreate, Project, Snapshot, Worker } from '../types'
import type { Row } from './batch.mjs'
import type { Preset, TemplateRule } from './presets.mjs'

export type Suggestion = { from: RuleParty; to: RuleParty; data: CompletionRuleCreate }
export type Connection = {
  rule: TemplateRule
  skipped?: boolean
  current?: CompletionRule
  from?: Worker
  to?: Worker
}

// Use the IDs returned by creation. A name found after a lost response,
// a skipped slot or a different profile can never be a new destination.
export function teamConnections(preset: Preset, rows: Row[], p: Project, snapshot?: Snapshot) {
  const ready = rows.every(({ result }) => result.status === 'created' || result.status === 'found')
  const available =
    ready && !p.storageHold && !p.activityStale && (!snapshot || unique(snapshot.projects, p.id) === p)
  const people = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const workers = new Map<number, Worker>()
  const slots = new Set(rows.map((r) => r.slot))
  const parties = available ? ruleParticipants(p, snapshot) : undefined
  for (const row of rows) {
    const { result, attemptedAccountId = 'default' } = row
    const w = result.status === 'created' && result.id && people.get(result.id)
    if (!w || w.archived || w.provider === 'claude' || (w.accountId ?? 'default') !== attemptedAccountId)
      continue
    workers.set(row.slot, w)
  }
  const key = (a: string, b: string) => JSON.stringify([a, b])
  const saved = new Map((p.completionRules ?? []).map((r) => [key(r.from, r.to), r]))
  const links: Connection[] = []
  const suggestions: Suggestion[] = []
  for (const rule of preset.rules ?? []) {
    const from = workers.get(rule.from)
    const to = workers.get(rule.to)
    const skipped = !slots.has(rule.from) || !slots.has(rule.to)
    const link: Connection = { rule, from, to, skipped }
    links.push(link)
    if (!from || !to || from === to) continue
    link.current = saved.get(key(from.id, to.id))
    const sender = parties?.get(from.id)
    const recipient = parties?.get(to.id)
    if (!sender || !recipient || link.current) continue
    const data: CompletionRuleCreate = {
      ...address(from, to),
      expectedRule: null,
      titleContains: rule.titleContains ?? null,
      note: rule.note,
      includeResult: rule.includeResult,
      defer: rule.defer,
    }
    suggestions.push({ from: sender, to: recipient, data })
  }
  return { ready, links, suggestions }
}
