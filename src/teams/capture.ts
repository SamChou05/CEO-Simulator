import { ruleAccount } from '../../server/completion-address.mjs'
import { agentLabels } from '../agentLabel'
import { uniqueById } from '../records'
import type { Project } from '../types'
import { captureRules, captureTeam, type Preset, type Role } from './presets.mjs'

// Keep source identity in the editor only. No worker IDs or account bindings
// enter the portable preset, and activity, messages and run state are irrelevant.
export function captureRoster(project: Project) {
  const workers = uniqueById(project.workers).filter((w) => !w.archived)
  const names = agentLabels(workers)
  const source = { ...project, workers }
  const members = captureTeam(source)
  return {
    scope: JSON.stringify([project.id, project.cwd, !!project.demo]),
    rows: workers.map((w, i) => ({
      id: w.id,
      label: names.get(w.id) ?? w.name,
      provider: w.provider ?? 'codex',
      account: w.accountId ?? 'default',
      eligible: !!ruleAccount(w),
      member: members[i],
    })),
    rules: captureRules(source),
  }
}

export type Capture = ReturnType<typeof captureRoster>

// Both endpoints must still belong to the selection. Assign the new slots
// in roster order, independent of click order and search results.
export function selectCapture(source: Capture, ids: Set<string>): Capture {
  const slots = new Map<number, number>()
  const rows = source.rows.filter((row, i) => {
    if (!ids.has(row.id)) return false
    slots.set(i, slots.size)
    return true
  })
  const rules = source.rules.flatMap((rule) => {
    const from = slots.get(rule.from)
    const to = slots.get(rule.to)
    return from === undefined || to === undefined ? [] : [{ ...rule, from, to }]
  })
  return { scope: source.scope, rows, rules }
}

export const captureIds = (source: Capture) => new Set(source.rows.map((row) => row.id))
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function captureCurrent(saved: Capture, current: Capture) {
  return same(saved, selectCapture(current, captureIds(saved)))
}

// The first N slots correspond to the capture. The regular editor appends
// manually added members after those slots and never changes member order.
export function reviseCapture(draft: Preset, original: Capture, selected: Capture) {
  const ids = captureIds(selected)
  const edits = new Map<string, Partial<Role>>()
  original.rows.forEach(({ id, member }, i) => {
    const current = draft.members[i]
    const fields = (Object.keys(member) as (keyof Role)[]).filter((key) => member[key] !== current[key])
    if (fields.length) edits.set(id, Object.fromEntries(fields.map((key) => [key, current[key]])))
  })
  const members = selected.rows.map(({ id, member }) => ({ ...member, ...edits.get(id) }))
  members.push(...draft.members.slice(original.rows.length))
  const dropping = original.rows.filter(({ id }) => edits.has(id) && !ids.has(id))
  const sameRoutes = same([...captureIds(original)], [...ids]) && same(original.rules, selected.rules)
  const replaceRules = !sameRoutes && !same(draft.rules ?? [], original.rules)
  const rules = sameRoutes ? (draft.rules ?? []) : selected.rules
  return { members, rules, dropping, replaceRules }
}
