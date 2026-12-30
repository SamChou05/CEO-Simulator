import type { ApiDefinition } from '../../server/component-api-spec.mjs'
import type { Project } from '../types'

export class ComponentCheckError extends Error {}

export type ComponentSource = {
  id: string
  name: string
  location: 'workspace' | 'sidebar' | 'chat' | 'abovePrompt'
  source: string
  permissions?: string[]
  apis?: ApiDefinition[]
  checks?: Array<{ id: string; value: string; expect: string; operation: string }>
}
export type OperationResult = { ok: true; data: unknown } | { ok: false; error: string }
export type ComponentEvent = { id: string; value: string | boolean; result?: OperationResult }

// Only the kind of workspace goes into the VM. The real workspace ID stays
// with the host for authorizing operations and isolating saved state.
export function componentHost(project: Project | undefined, space?: string) {
  if (space !== undefined && !project)
    return { key: space, data: space.startsWith('custom-') ? 'custom' : space }
  if (project && space === undefined) return { key: project.id, data: projectData(project) }
  throw new Error('Missing or ambiguous workspace for this component.')
}

// Construct a new, bounded object. Neither chat, file paths, detailed issues,
// account metadata nor Relay callbacks belong in a component's VM.
export function projectData(project: Project) {
  let truncated = false
  let remaining = 110000
  const clip = (value: string | undefined, limit = 240) => {
    if (!value) return ''
    if (value.length > limit) truncated = true
    return value.slice(0, limit)
  }
  function take<T, U>(items: T[], row: (item: T) => U, budget: number) {
    const result: U[] = []
    for (const item of items) {
      const next = row(item)
      const cost = JSON.stringify(next).length + 1
      if (cost > budget || cost > remaining) {
        truncated = true
        break
      }
      remaining -= cost
      budget -= cost
      result.push(next)
    }
    return result
  }
  return {
    name: clip(project.name),
    branch: clip(project.branch),
    agents: take(
      project.workers.filter((w) => !w.archived),
      (w) => ({
        id: clip(w.id),
        name: clip(w.name),
        role: clip(w.role),
        running: !!w.run && !project.activityStale,
      }),
      26000,
    ),
    tasks: take(
      project.tasks,
      (t) => ({
        id: clip(t.id),
        title: clip(t.title, 500),
        status: t.status,
        worker: clip(t.worker),
      }),
      remaining,
    ),
    openIssues: project.issues.filter((i) => !i.closed).length,
    stale: !!project.activityStale,
    truncated,
  }
}

// The code and its data are distinct. Only the design (including source)
// goes to the model on refinement. A revision can restore both atomically.
export type Values = Record<string, string>
export const stateKey = (project: string, id: string) => JSON.stringify([project, id])
export function encodeState(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('The component must return a state object.')
  const encoded = JSON.stringify(value)
  if (encoded.length > 12000) throw new Error('This component exceeded its 12,000 character state limit.')
  return encoded
}
export function readValues(raw: unknown): Values {
  const values: Values = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return values
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val !== 'string' || val.length > 12000 || !key.startsWith('[')) continue
    try {
      values[key] = encodeState(JSON.parse(val))
    } catch {}
  }
  return values
}
export function retainValues(values: Values, before?: ComponentSource[], after?: ComponentSource[]) {
  const ids = new Set(
    after
      ?.filter(
        (c) =>
          !c.apis?.length &&
          before?.some((old) => !old.apis?.length && c.id === old.id && c.source === old.source),
      )
      .map((c) => c.id),
  )
  const kept: Values = {}
  for (const [key, value] of Object.entries(values)) {
    try {
      const pair = JSON.parse(key)
      if (Array.isArray(pair) && ids.has(pair[1])) kept[key] = value
    } catch {}
  }
  return kept
}
