export type Example = {
  id: string
  provider: string
  operation: string
  project?: string
  task?: string
  at: number
  request: string
  result: string
  correction?: string
  steps: string[]
  outcome: 'applied' | 'completed'
}
export type Workflow = {
  title: string
  steps: string[]
  inputs: string[]
  preferences: string[]
  checks: string[]
}
export type Saved = { id: string; ids: string[]; workflow: Workflow }
export type History = {
  space: string
  revision: number
  recording: boolean
  enabled: boolean
  examples: Example[]
  groups: { ids: string[]; reason: string }[]
  saved: Saved[]
}
export type Request =
  | { action: 'inspect' }
  | { action: 'settings'; enabled: boolean }
  | { action: 'correct'; id: string; correction: string }
  | { action: 'forget' | 'remove'; id: string }
  | { action: 'preview'; ids: string[] }
  | { action: 'analyze'; ticket: string; account: string }
  | { action: 'save'; draft: string }

const text = (value: unknown) => typeof value === 'string' && !!value.trim()
const list = (values: string[]) => Array.isArray(values) && values.every(text)
export const validWorkflow = (workflow: Workflow) =>
  text(workflow?.title) &&
  list(workflow.preferences) &&
  [workflow.steps, workflow.inputs, workflow.checks].every((values) => list(values) && values.length > 0)

export function validHistory(history: History, space: string) {
  if (
    history?.space !== space ||
    !Number.isSafeInteger(history.revision) ||
    typeof history.recording !== 'boolean' ||
    typeof history.enabled !== 'boolean' ||
    (history.enabled && !history.recording) ||
    !Array.isArray(history.examples) ||
    !Array.isArray(history.saved) ||
    !Array.isArray(history.groups)
  )
    return false
  const byId = new Map(history.examples.map((example) => [example.id, example]))
  const related = (ids: string[]) =>
    list(ids) &&
    ids.length >= 2 &&
    ids.length <= 6 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => byId.has(id) && byId.get(id)?.project === byId.get(ids[0])?.project)
  return (
    byId.size === history.examples.length &&
    history.examples.every(
      (example) =>
        text(example.id) &&
        example.id !== '*' &&
        [example.provider, example.operation, example.request, example.result].every(text) &&
        [example.project, example.task, example.correction].every(
          (v) => v === undefined || typeof v === 'string',
        ) &&
        Number.isSafeInteger(example.at) &&
        Number.isFinite(new Date(example.at).getTime()) &&
        list(example.steps) &&
        ['applied', 'completed'].includes(example.outcome),
    ) &&
    history.groups.every((group) => related(group.ids) && text(group.reason)) &&
    history.saved.every((saved) => text(saved.id) && related(saved.ids) && validWorkflow(saved.workflow))
  )
}

// The preview is the last chance to spot a changed or unrelated source before authorizing a send.
export type Excerpt = Pick<Example, 'request' | 'result' | 'steps' | 'correction' | 'outcome'>
export type Payload = { examples: (Excerpt & { number: number })[] }
export function validPreview(payload: Payload, selected: Example[]) {
  return (
    Array.isArray(payload?.examples) &&
    Object.keys(payload).length === 1 &&
    payload.examples.length === selected.length &&
    payload.examples.every((item, i) => {
      const source = selected[i]
      return (
        item.number === i + 1 &&
        Object.keys(item).length === (source.correction ? 6 : 5) &&
        source.request === item.request &&
        source.result === item.result &&
        source.correction === item.correction &&
        source.outcome === item.outcome &&
        JSON.stringify(source.steps) === JSON.stringify(item.steps)
      )
    })
  )
}
