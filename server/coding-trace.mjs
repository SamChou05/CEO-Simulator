import { identifier } from './attempt-evidence.mjs'
import { startTrace } from './traces.mjs'

// Bind only to this dispatch. A saved project, a reused native turn ID or a
// resumed task must never inherit a handle or any of the previous item IDs.
const traces = new WeakMap()
export const codingTrace = (run) => traces.get(run)?.trace

export function setCodingTrace(run, trace, observeItems = false) {
  if (trace.id) traces.set(run, { trace, items: observeItems ? new Map() : undefined })
}

export function startCodingTrace(db, project, worker, task) {
  const claude = worker.provider === 'claude'
  const trace = startTrace(db, 'coding', {
    provider: claude ? 'claude' : 'codex',
    operation: !claude || task?.claudePatch ? 'coding' : task?.reviewedText ? 'review' : 'chat',
    coverage: claude ? 'summary' : 'events',
    model: worker.run.settings?.model,
    project: project.id,
    task: worker.run.task,
    worker: worker.id,
  })
  setCodingTrace(worker.run, trace, !claude)
}

export function traceApproval(live, kind) {
  if (live?.issue?.kind !== 'permission') return
  const tool =
    live.issue.method === 'item/commandExecution/requestApproval'
      ? 'command'
      : live.issue.method === 'item/fileChange/requestApproval'
        ? 'file'
        : 'other'
  const item = live.commandItem ?? live.fileItem
  codingTrace(live.run)?.event(kind, { tool, item: identifier(item) ? item : live.issue.id, native: true })
}

const tools = new Map([
  ['commandExecution', 'command'],
  ['fileChange', 'file'],
  ['mcpToolCall', 'mcp'],
  ['webSearch', 'search'],
  ['dynamicToolCall', 'other'],
  ['collabAgentToolCall', 'other'],
  ['imageView', 'other'],
  ['imageGeneration', 'other'],
])

function outcome(item) {
  if (
    ['failed', 'declined'].includes(item.status) ||
    item.success === false ||
    item.error ||
    item.result?.isError === true ||
    (Number.isSafeInteger(item.exitCode) && item.exitCode !== 0)
  )
    return 'tool.failed'
  if (item.status === 'completed' || item.success === true || item.exitCode === 0) return 'tool.succeeded'
  return 'tool.completed'
}

// The final turn can repeat streamed items or supply the only evidence of
// a tool result. Never infer execution from an approval or a patch preview.
export function traceCodingItem(run, turn, item, completed) {
  const state = traces.get(run)
  const tool = tools.get(item?.type)
  if (!state?.items || !tool || !turn || turn !== run.turn || !identifier(item.id)) return
  const { trace, items } = state
  const key = item.type + ':' + item.id
  const prior = items.get(key)
  if (prior === true || (prior === false && !completed) || (prior == null && items.size >= 4096)) return
  if (completed && item.status === 'inProgress') return
  items.set(key, completed)
  const kind = completed ? outcome(item) : 'tool.started'
  const fields = { tool, item: item.id, native: true }
  trace.event(kind, fields)
  if (
    tool === 'file' &&
    kind === 'tool.succeeded' &&
    item.status === 'completed' &&
    Array.isArray(item.changes) &&
    item.changes.some((change) => typeof change?.path === 'string' && change.path.trim())
  )
    trace.event('change.applied', fields)
}
