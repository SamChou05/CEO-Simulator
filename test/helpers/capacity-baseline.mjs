import assert from 'node:assert/strict'
import { input, options } from '../../server/codex.mjs'
import { dispatchHead } from '../../server/queue-head.mjs'
import { openIssue } from '../../server/scheduling.mjs'
import { hasUsageLimits } from '../../server/usage/missions.mjs'
import { until } from './codex-loopback.mjs'

// This trial has one independent task per worker, no messages or project limits.
// Only count ready heads. Connecting workers already occupy workspace slots.
function runnable(relay, p) {
  if (p.paused || relay.runtimeWrites.hold(p)) return false
  return p.workers.some((w) => {
    if (w.run || w.archived || w.queuePaused || openIssue(p, w.id)) return false
    const head = dispatchHead(p, w, undefined, relay.workerAvailable(p, w))
    return head?.task && !head.issue
  })
}

// UTF-8 of the decoded provider input JSON and tool schemas, not HTTP sizes
// or token counts. Context is a subset: Relay's wrapped developer text.
function bytes(requests) {
  let inputBytes = 0
  let contextBytes = 0
  let toolBytes = 0
  for (const { input, tools } of requests) {
    inputBytes += Buffer.byteLength(JSON.stringify(input))
    toolBytes += Buffer.byteLength(JSON.stringify(tools))
    for (const item of input) {
      if (item.role !== 'developer') continue
      for (const { text } of item.content)
        if (/^<relay(Active>|Body)/.test(text)) contextBytes += Buffer.byteLength(text)
    }
  }
  return { inputBytes, contextBytes, toolBytes }
}

const prompt = ({ input }) => input.findLast((item) => item.role === 'user')?.content.at(-1)?.text

// A separate fresh thread, same checkout, model settings and user prompt.
// Keep the CLI policies, remove Relay instructions, tools and turn context.
async function compare(c, p, requests) {
  const task = p.tasks.find((t) => t.title === prompt(requests[0]))
  const { settings } = task.attempts[0]
  const config = options(p.cwd)
  delete config.developerInstructions
  const { thread } = await c.rpc('thread/start', { ...config, model: settings.model })
  const before = requests.length
  let done
  const observe = ({ method, params }) => {
    if (method === 'turn/completed' && params.threadId === thread.id) done = params.turn
  }
  c.on('event', observe)
  try {
    const { turn } = await c.rpc('turn/start', {
      threadId: thread.id,
      cwd: p.cwd,
      ...settings,
      input: input(task.title),
    })
    await until(() => done, 'direct CLI comparison')
    assert.equal(done.id, turn.id)
    assert.equal(done.status, 'completed')
  } finally {
    c.off('event', observe)
  }
  assert.equal(requests.length, before + 1)
  const relay = requests[0]
  const direct = requests[before]
  assert.equal(prompt(relay), task.title)
  assert.equal(prompt(direct), task.title)
  assert.equal(direct.model, relay.model)
  assert.equal(direct.reasoning?.effort, relay.reasoning?.effort)
  assert.ok(!direct.tools.some((tool) => tool.name?.startsWith('relay_')))
  return { assignment: task.title, relay: bytes([relay]), direct: bytes([direct]) }
}

export function capacityBaseline(relay, c, assignments, requests) {
  const projects = relay.projects.filter((p) => !p.demo)
  // A replayed notification for the same native turn isn't another start.
  // In this one-assignment-per-thread trial a second distinct turn is.
  const starts = new Set()
  const threads = new Set()
  const started = ({ method, params }) => {
    if (method !== 'turn/started') return
    starts.add(JSON.stringify([params.threadId, params.turn.id]))
    threads.add(params.threadId)
  }
  c.on('event', started)
  // Integrate the previous published state once per wall interval. Start at
  // the first saved assignment and stop at the last completion, excluding
  // test polling after completion. A full cap is a real wait, never idle.
  let start, last, end, state
  const elapsed = { runnableIdleMs: 0, capacityWaitMs: 0 }
  function observe() {
    if (end !== undefined) return
    const now = performance.now()
    const tasks = projects.flatMap((p) => p.tasks)
    if (!tasks.length) return
    start ??= now
    if (state) elapsed[state] += now - last
    last = now
    if (tasks.length === assignments.length && tasks.every((t) => t.status === 'completed')) {
      end = now
      return
    }
    state = undefined
    if (!projects.some((p) => runnable(relay, p))) return
    const { occupied, limit } = relay.capacity.snapshot(projects)
    state = limit && occupied >= limit ? 'capacityWaitMs' : 'runnableIdleMs'
  }
  async function report() {
    c.off('event', started)
    assert.ok(end !== undefined)
    assert.ok(projects.every((p) => !hasUsageLimits(p) && !p.messages.length))
    // Every scripted assignment has a unique prompt and a single final answer.
    // Repeated or unrecognized prompts are excess requests in this trial only.
    const expected = new Set(assignments.map((a) => a.title))
    let unnecessaryRequests = 0
    for (const request of requests) if (!expected.delete(prompt(request))) unnecessaryRequests++
    const ms = (value) => Number(value.toFixed(2))
    const trial = {
      turns: starts.size,
      requests: requests.length,
      duplicateStarts: starts.size - threads.size,
      unnecessaryRequests,
      issues: projects.reduce((sum, p) => sum + p.issues.length, 0),
      wallMs: ms(end - start),
      runnableIdleMs: ms(elapsed.runnableIdleMs),
      capacityWaitMs: ms(elapsed.capacityWaitMs),
      ...bytes(requests),
    }
    // The direct comparison adds one request to the shared loopback endpoint.
    // Capture all trial counts and sizes before starting it.
    const sample = projects.find((p) => p.id === assignments[0].project)
    return { ...trial, comparison: await compare(c, sample, requests) }
  }
  return { observe, report }
}
