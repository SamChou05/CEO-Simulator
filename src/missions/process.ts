import { privateText } from '../../server/files/private.mjs'
import { instantiate, stageLimit, validWorkflow, type Plan } from './plan'
import type { acceptedLayout } from './reuseStages'

export type ProcessShape = NonNullable<ReturnType<typeof acceptedLayout>>
export type SavedProcess = ProcessShape & { id: string; name: string }
export const processesKey = (project: string) => 'relay:missions:processes:' + project
export const processSlot = (project: string, id: string) =>
  'relay:missions:process-run:' + JSON.stringify([project, id])

// Construct a new workflow from the small approved schema. No stage IDs,
// owners or identifiers from the source mission are retained in storage.
function workflow(process: ProcessShape) {
  return {
    goal: '',
    steps: process.stages.map(({ title, review, deps, codeDeps }, index) => ({
      id: 'stage-' + (index + 1),
      worker: '',
      title,
      review,
      deps,
      codeDeps,
      context: '',
      files: '',
      expected: '',
    })),
  }
}

export function startProcess(process: SavedProcess, defaultReview = false) {
  const plan = instantiate(workflow(process))
  if (defaultReview) for (const step of plan.steps) step.review = true
  return plan
}

const plain = (text: string, max: number) =>
  typeof text === 'string' && text.length <= max && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(text) && !privateText(text)
const only = (value: object, keys: string[]) =>
  !!value && Object.keys(value).every((key) => keys.includes(key))

export function validProcess(value: SavedProcess) {
  return (
    only(value, ['id', 'name', 'decisions', 'stages']) &&
    typeof value.id === 'string' &&
    /^[a-f0-9-]{36}$/.test(value.id) &&
    plain(value.name, 80) &&
    !!value.name.trim() &&
    typeof value.decisions === 'boolean' &&
    Array.isArray(value.stages) &&
    value.stages.length <= stageLimit &&
    value.stages.every(
      (s) =>
        only(s, ['deps', 'codeDeps', 'review', 'title', 'check']) &&
        plain(s.title, 200) &&
        typeof s.check === 'boolean' &&
        (!s.check || s.review),
    ) &&
    value.stages.some((s) => s.review) &&
    validWorkflow(workflow(value))
  )
}

export function readProcesses(text: string): SavedProcess[] | undefined {
  if (!text) return []
  try {
    const entries: SavedProcess[] = JSON.parse(text)
    if (
      Array.isArray(entries) &&
      entries.every(validProcess) &&
      new Set(entries.map((e) => e.id)).size === entries.length &&
      new Set(entries.map((e) => e.name.trim().toLowerCase())).size === entries.length
    )
      return entries
  } catch {
    /* Keep unreadable browser data intact. */
  }
}

export function processProblem(process: SavedProcess, plan: Plan) {
  if (plan.source || process.stages.some((s, i) => !plan.steps[i] || (s.review && !plan.steps[i].review)))
    return 'This draft is missing a required stage or review. Return to saved processes and start a fresh draft.'
  if (plan.turnLimit === undefined) return 'Choose a turn limit for this run. Enter 0 for no mission cap.'
  if (process.decisions && !plan.decisionRefs?.length)
    return 'Choose current required decisions before launch.'
  const unconfigured = process.stages.findIndex((s, i) => s.check && !plan.steps[i].expected.trim())
  if (unconfigured >= 0)
    return (
      'Enter new success criteria for stage ' + (unconfigured + 1) + ' and review its check before accepting.'
    )
}
