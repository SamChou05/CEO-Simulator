import assert from 'node:assert/strict'
import { input, options } from '../../server/codex.mjs'
import { dispatchHead } from '../../server/queue-head.mjs'
import { openIssue } from '../../server/scheduling.mjs'
import { hasUsageLimits } from '../../server/usage/missions.mjs'
import { id } from '../../server/store.mjs'
import { activeMarker, providerGroup } from './context-groups.mjs'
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

const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value))
const wrapped = (text) => /^<relay(Active>|Body)/.test(text)
const prompt = ({ input }) => input.findLast((item) => item.role === 'user')?.content.at(-1)?.text
const difference = (a, b) => Object.fromEntries(Object.keys(a).map((key) => [key, a[key] - b[key]]))

// UTF-8 after decoding the request. inputTextBytes counts message text,
// contextBytes only the wrapped developer text. Removing those parts also
// removes their escaping, content envelopes and separators from the JSON.
function inputSize(input) {
  let contextBytes = 0
  let inputTextBytes = 0
  const remaining = input.flatMap((item) => {
    for (const part of item.content ?? []) if (part.text) inputTextBytes += Buffer.byteLength(part.text)
    if (item.role !== 'developer') return [item]
    const content = item.content.filter(({ text }) => {
      if (!wrapped(text)) return true
      contextBytes += Buffer.byteLength(text)
      return false
    })
    return content.length ? [{ ...item, content }] : []
  })
  const inputBytes = jsonBytes(input)
  const remainingInputBytes = jsonBytes(remaining)
  return {
    inputBytes,
    inputTextBytes,
    contextBytes,
    wrappedJsonBytes: inputBytes - remainingInputBytes,
    remainingInputBytes,
  }
}

function bytes(requests) {
  const total = {}
  for (const { input, tools } of requests) {
    const sizes = { ...inputSize(input), toolBytes: jsonBytes(tools) }
    for (const [key, size] of Object.entries(sizes)) total[key] = (total[key] ?? 0) + size
  }
  return total
}

// History includes the previous assistant answer. Charge the separating
// comma to the added input, so both slices sum to the cumulative JSON size.
function split({ input }, first, result) {
  const last = input.findLastIndex((item) => item.role === 'assistant')
  assert.ok(last >= 0)
  assert.deepEqual(
    input[last].content.map((part) => part.text),
    [result],
  )
  assert.deepEqual(contextParts(input.slice(0, last)), contextParts(first.input))
  const history = inputSize(input.slice(0, last + 1))
  return { history, added: difference(inputSize(input), history) }
}

function contextParts(input) {
  return input
    .filter((item) => item.role === 'developer')
    .flatMap((item) => item.content.map((part) => part.text))
    .filter(wrapped)
}

// A changed team roster or assignment changes the body hash. Measure exact
// repeated instruction lines inside newly appended bodies, without newlines,
// separately from context already present in the history.
function bodyLines({ input }) {
  const current = input.slice(input.findLastIndex((item) => item.role === 'assistant') + 1)
  const parts = contextParts(current)
  const ref = activeMarker(current).groups.relayBody
  if (!parts.some((text) => text.startsWith('<relayBody'))) return []
  return providerGroup(parts, 'relayBody', ref).split('\n')
}

function pair(relay, direct, title) {
  assert.equal(prompt(relay), title)
  assert.equal(prompt(direct), title)
  assert.equal(direct.model, relay.model)
  assert.equal(direct.reasoning?.effort, relay.reasoning?.effort)
  assert.ok(!direct.tools.some((tool) => tool.name?.startsWith('relay_')))
  const left = bytes([relay])
  const right = bytes([direct])
  return { assignment: title, relay: left, direct: right, delta: difference(left, right) }
}

async function directTurn(c, threadId, cwd, settings, text) {
  let done
  const observe = ({ method, params }) => {
    if (method === 'turn/completed' && params.threadId === threadId) done = params.turn
  }
  c.on('event', observe)
  try {
    const { turn } = await c.rpc('turn/start', { threadId, cwd, ...settings, input: input(text) })
    await until(() => done, 'direct CLI comparison')
    assert.equal(done.id, turn.id)
    assert.equal(done.status, 'completed')
    return turn.id
  } finally {
    c.off('event', observe)
  }
}

// Keep the CLI policies and checkout, remove Relay instructions and tools.
// Both follow-ups use their original threads, including the same prior reply.
async function compare(coordinator, c, p, requests) {
  const first = requests[0]
  const task = p.tasks.find((t) => t.title === prompt(first))
  const worker = p.workers.find((w) => w.id === task.worker)
  const original = worker.codex
  const firstResult = task.result
  const { settings } = task.attempts[0]
  const config = options(p.cwd)
  delete config.developerInstructions
  const { thread } = await c.rpc('thread/start', { ...config, model: settings.model })
  assert.notEqual(thread.id, original)
  const before = requests.length
  const directId = await directTurn(c, thread.id, p.cwd, settings, task.title)
  assert.equal(requests.length, before + 1)
  const initial = pair(first, requests[before], task.title)

  const title = 'Verify the API1 result.'
  const key = await coordinator.action({ type: 'task', project: p.id, key: id(), worker: worker.id, title })
  const next = p.tasks.find((t) => t.id === key)
  await until(() => next.status === 'completed', 'API1 follow-up')
  assert.equal(worker.codex, original)
  assert.equal(next.attempts.length, 1)
  assert.deepEqual(next.attempts[0].settings, settings)
  assert.equal(requests.length, before + 2)
  const nextId = await directTurn(c, thread.id, p.cwd, settings, title)
  assert.equal(requests.length, before + 3)

  assert.equal(task.result, firstResult)
  assert.deepEqual(
    worker.chat.filter((item) => item.role === 'agent').map((item) => item.text),
    [firstResult, next.result],
  )
  for (const [threadId, ids] of [
    [original, [task.attempts[0].turn, next.attempts[0].turn]],
    [thread.id, [directId, nextId]],
  ]) {
    const turns = await c.history(threadId)
    assert.deepEqual(
      turns.map((t) => t.id),
      ids,
    )
    assert.deepEqual(
      turns.map((t) =>
        t.items
          .filter((item) => item.type === 'userMessage')
          .flatMap((item) => item.content.map((part) => part.text)),
      ),
      [[task.title], [title]],
    )
    assert.deepEqual(
      turns.map((t) => t.items.filter((item) => item.type === 'agentMessage').map((item) => item.text)),
      [[task.result], [next.result]],
    )
  }
  const [relay, direct] = requests.slice(before + 1)
  const followUp = pair(relay, direct, title)
  Object.assign(followUp.relay, split(relay, first, task.result))
  Object.assign(followUp.direct, split(direct, requests[before], task.result))
  for (const slice of ['history', 'added']) {
    followUp.delta[slice] = difference(followUp.relay[slice], followUp.direct[slice])
  }
  const prior = new Set(bodyLines(first))
  const lines = bodyLines(relay)
  const lineBytes = (lines) => lines.reduce((n, line) => n + Buffer.byteLength(line), 0)
  followUp.bodyLineBytes = lineBytes(lines)
  followUp.repeatedBodyLineBytes = lineBytes(lines.filter((line) => prior.has(line)))
  return { ...initial, followUp }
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
    // The comparison adds a direct request and two matched follow-ups.
    // Capture all trial counts and sizes before starting it.
    const sample = projects.find((p) => p.id === assignments[0].project)
    return { ...trial, comparison: await compare(relay, c, sample, requests) }
  }
  return { observe, report }
}
