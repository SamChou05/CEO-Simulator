import { validText, type Version } from './workbench/model'

export type Plan = Pick<Version, 'routine' | 'layout' | 'accent'> & { sources: number[] }
export type Proposal = {
  plan: Plan
  target?: number
  base: number
  fieldIds: string[]
  labels: string[]
  messages: string[]
}

function record(
  value: unknown,
  required: string[],
  optional: string[] = [],
): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key))
  )
}

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function fieldId(value: unknown, base: number): value is string {
  if (typeof value !== 'string') return false
  if (/^initial-[0-5]$/.test(value)) return true
  const created = Number(/^revision-([1-9]\d*)-[0-5]$/.exec(value)?.[1])
  return created >= 2 && created <= base
}

function label(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    !!value.trim() &&
    validText(value, max) &&
    !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
  )
}

function fieldLabels(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length >= 1 &&
    value.length <= 6 &&
    value.every((item) => label(item, 60)) &&
    new Set(value.map((item) => item.trim().toLowerCase())).size === value.length
  )
}

function readPlan(value: unknown, fieldCount: number): Plan | undefined {
  if (!record(value, ['routine', 'layout', 'accent', 'sources'])) return
  const { routine, layout, accent, sources } = value
  if (!record(routine, ['name', 'instructions', 'fields'])) return
  const { name, instructions, fields } = routine
  if (
    !label(name, 48) ||
    typeof instructions !== 'string' ||
    !instructions.trim() ||
    !validText(instructions, 2000) ||
    !fieldLabels(fields) ||
    (layout !== 'columns' && layout !== 'stacked' && layout !== 'writing-first') ||
    (accent !== 'default' &&
      accent !== 'teal' &&
      accent !== 'amber' &&
      accent !== 'rose' &&
      accent !== 'blue') ||
    !Array.isArray(sources) ||
    sources.length !== fields.length ||
    !sources.every((source) => Number.isSafeInteger(source) && source >= -1 && source < fieldCount)
  )
    return
  return { routine: { name, instructions, fields }, layout, accent, sources }
}

export function readProposal(raw: string): Proposal | undefined {
  let saved: unknown
  try {
    saved = JSON.parse(raw)
  } catch {
    return
  }
  if (!record(saved, ['plan', 'base', 'fieldIds', 'labels', 'messages'], ['target'])) return
  const { base, fieldIds, labels, messages, target } = saved
  if (
    !revision(base) ||
    (target !== undefined && (!revision(target) || target >= base)) ||
    !fieldLabels(labels) ||
    !Array.isArray(fieldIds) ||
    fieldIds.length !== labels.length ||
    !fieldIds.every((id) => fieldId(id, base)) ||
    new Set(fieldIds).size !== fieldIds.length ||
    !Array.isArray(messages) ||
    messages.length > 4 ||
    !messages.every((message) => typeof message === 'string' && message.length <= 4000)
  )
    return
  const plan = readPlan(saved.plan, fieldIds.length)
  if (!plan) return
  return { plan, base, fieldIds, labels, messages, ...(target !== undefined && { target }) }
}

export function remapProposal(draft: Proposal, current: Version): Proposal {
  const sources = draft.plan.sources.map((source) => {
    const id = draft.fieldIds[source]
    return id === undefined ? -1 : current.fieldIds.indexOf(id)
  })
  return {
    ...draft,
    plan: { ...draft.plan, sources },
    base: current.revision,
    fieldIds: [...current.fieldIds],
    labels: [...current.routine.fields],
  }
}
