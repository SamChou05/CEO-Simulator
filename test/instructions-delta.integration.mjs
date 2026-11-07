// Installed Codex with disposable homes and a scripted loopback. The usage
// fields are fabricated. Measure complete serialized requests, including history.
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'
import { activeMarker, groupText, providerGroup } from './helpers/context-groups.mjs'

const rules = Array.from(
  { length: 90 },
  (_, i) =>
    'Case ' +
    (100 + i) +
    ' · For café orders, preserve the signed ledger amount and reconcile in whole cents.',
).join('\n')
const instructions = (fee) => rules + '\nSettlement fee in cents: ' + fee
const placeholder = 'Instructions for this worker: use the current relayInstructions group.'
const amounts = [310, 962, 418, 210, 572, 840, 923, 133]
const developer = (items) =>
  items.filter((x) => x.role === 'developer').flatMap((x) => x.content.map((p) => p.text))

// Read only the groups selected by the latest marker. An earlier instruction
// stays in CLI history after edit or clear and must never win by text search.
function current(input) {
  const active = activeMarker(input)
  const history = developer(input)
  function resolve(name) {
    const ref = active.groups[name]
    const chunks = history.filter((s) => s.startsWith('<' + ref.id + 'p'))
    assert.equal(chunks.length, ref.parts)
    return providerGroup(chunks, name, ref)
  }
  const body = resolve('relayBody')
  const line = active.groups.relayInstructions && resolve('relayInstructions')
  assert.equal(body.includes(placeholder), !!line)
  return { active, body, line }
}

// The responder knows neither the worker profile nor any expected answer.
function respond({ input }) {
  const { body, line } = current(input)
  const title = input.findLast((item) => item.role === 'user').content.at(-1).text
  const gross = Number(title.match(/Gross: (\d+) cents/)[1])
  const fee = (line ?? body).match(/^Settlement fee in cents: (\d+)$/m)
  const file = body.match(/^File scope: (.+)$/m)[1]
  return JSON.stringify({ file, net: gross - Number(fee?.[1] ?? 0) })
}

function traffic(requests) {
  const size = (select) => requests.reduce((n, row) => n + Buffer.byteLength(JSON.stringify(select(row))), 0)
  return {
    requests: requests.length,
    inputBytes: size((r) => r.input),
    toolSchemaBytes: size((r) => r.tools),
    requestBytes: size((r) => r),
  }
}

async function run(t, split) {
  const { root, c, requests } = await isolated(t, respond)
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Settlement', root, 'main'))
  const relay = new Coordinator(db, c)
  const [p] = relay.projects
  const act = (type, data) => relay.action({ project: p.id, key: id(), type, ...data })
  const profile = { name: 'Auditor', role: 'Reconcile' }
  const worker = await act('worker', { ...profile, instructions: instructions(137) })
  // Use the coordinator's original string preview as the paired control.
  const context = relay.context.bind(relay)
  let inline
  t.mock.method(relay, 'context', (...args) => {
    inline = context(...args.slice(0, 4))
    if (!split) return inline
    // Isolate instruction reuse. Keep the same inline assignment in both
    // arms, as in the separate brief comparison.
    const prompt = context(...args)
    return prompt.assignment ? { ...prompt, assignment: undefined, body: prompt.inlineAssignment() } : prompt
  })
  const starts = []
  c.on('event', ({ method, params }) => {
    if (method === 'turn/started') starts.push([params.threadId, params.turn.id])
  })
  const rpc = t.mock.method(c, 'rpc')
  const submitted = () =>
    rpc.mock.calls.filter((call) => call.arguments[0] === 'turn/start').map((call) => call.arguments[1])
  const answers = []
  async function assign(gross, fee) {
    const n = answers.length
    const files = 'src/settlement-' + (n + 1) + '.js'
    const title = `Reconcile ${files}. Gross: ${gross} cents. Deduct the current settlement fee, zero if absent.`
    const taskId = await act('task', { worker, files, title })
    const task = p.tasks.find((t) => t.id === taskId)
    await until(() => task.status === 'completed' || p.issues.length, title)
    assert.equal(task.status, 'completed', p.issues[0]?.reason)
    assert.equal(task.attempts.length, 1)
    assert.equal(requests.length, n + 1)
    assert.equal(starts.length, n + 1)
    assert.deepEqual(starts[n], [p.workers[0].codex, task.attempts[0].turn])
    assert.equal(submitted().length, n + 1)
    const { input, tools } = requests[n]
    const { active, body, line } = current(input)
    const sent = submitted()[n].additionalContext
    assert.deepEqual(active, JSON.parse(sent.relayActive.value))
    assert.deepEqual([active.worker, active.task, active.attempt], [worker, taskId, task.attempts[0].id])
    assert.equal(active.mode, 'assignment')
    assert.equal(active.lead, false)
    assert.equal(active.delegate, false)
    assert.equal(body, groupText(sent))
    assert.equal(input.findLast((x) => x.role === 'user').content.at(-1).text, title)
    assert.deepEqual(tools, requests[0].tools)
    const fresh = developer(input.slice(input.findLastIndex((x) => x.role === 'assistant') + 1))
    const published = fresh.filter((s) => s.startsWith('<relayInstructions'))
    if (split && fee !== 0) {
      assert.equal(line, groupText(sent, 'relayInstructions'))
      assert.equal(line, 'Instructions for this worker: ' + instructions(fee))
      assert.doesNotMatch(body, /Settlement fee in cents:/)
      assert.equal(
        published.length,
        n === 0 || n === amounts.length ? active.groups.relayInstructions.parts : 0,
      )
    } else {
      assert.equal(active.groups.relayInstructions, undefined)
      assert.equal(published.length, 0)
    }
    assert.equal(line ? body.replace(placeholder, () => line) : body, inline)
    if (!fee) assert.doesNotMatch(body, /Instructions for this worker:|Settlement fee in cents:/)
    assert.deepEqual(JSON.parse(task.result), { file: files, net: gross - fee })
    answers.push(task.result)
  }
  for (const gross of amounts) await assign(gross, 137)
  // Same-length tail edit, then a clear. Keep both outside the stable window.
  await act('editWorker', {
    ...profile,
    id: worker,
    expectedProfileRevision: 0,
    instructions: instructions(139),
  })
  await assign(500, 139)
  await act('editWorker', { ...profile, id: worker, expectedProfileRevision: 1, instructions: '' })
  await assign(500, 0)
  assert.equal(new Set(starts.map(([thread]) => thread)).size, 1)
  assert.equal(new Set(starts.map(([, turn]) => turn)).size, amounts.length + 2)
  assert.equal(p.issues.length + p.messages.length, 0)
  assert.equal(requests.length, amounts.length + 2)
  return {
    answers,
    tools: requests[0].tools,
    first: traffic(requests.slice(0, 1)),
    stable: traffic(requests.slice(0, amounts.length)),
    all: traffic(requests),
  }
}

test(
  'file-scoped assignments reuse current worker instructions until edit or clear',
  { timeout: 30000 },
  async (t) => {
    const pair = []
    for (const split of [false, true])
      await t.test(split ? 'split' : 'inline', async (sub) => {
        const { answers, tools, ...metrics } = await run(sub, split)
        pair.push({ answers, tools, metrics })
      })
    if (pair.length !== 2) return // The failed subtest reports its own assertion.
    const [inline, split] = pair
    assert.deepEqual(split.answers, inline.answers)
    assert.deepEqual(split.tools, inline.tools)
    assert.ok(split.metrics.stable.inputBytes < inline.metrics.stable.inputBytes)
    assert.ok(split.metrics.stable.requestBytes < inline.metrics.stable.requestBytes)
    t.diagnostic(
      'instructions-delta ' +
        JSON.stringify({
          provenance: 'scripted',
          instructionBytes: Buffer.byteLength(instructions(137)),
          inline: inline.metrics,
          split: split.metrics,
        }),
    )
  },
)
