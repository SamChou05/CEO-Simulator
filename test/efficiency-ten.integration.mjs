// One installed CLI, one loopback endpoint, sequential turns. Compare work,
// not scheduler throughput. Each pair uses the same checkout and file contents.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { input, options } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'
import { coordinationUsage } from './helpers/coordination-usage.mjs'

const projects = ['API', 'Web', 'QA']
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
const relayTool = (tool) => tool.name?.startsWith('relay_')
const lastText = (items, role) => items.findLast((item) => item.role === role)?.content.at(-1).text

// Derive the command from the actual prompt and prior answer, without access
// to the fixtures or acceptance oracle. The CLI has to produce the file.
function respond({ input }) {
  const last = input.at(-1)
  if (last.type === 'function_call_output') return last.output.trim().split('\n').at(-1)
  const [, name, step] = /^Sum ((?:API|Web|QA)\d+)-([12])\.txt\./.exec(lastText(input, 'user'))
  const prior = step === '1' ? '0' : lastText(input, 'assistant')
  assert.match(prior, /^\d+$/)
  const file = name + '-' + step
  return tool('exec_command', {
    cmd: `awk -v n=${prior} '{n += $1} END {print n}' ${file}.txt > ${file}.sum && cat ${file}.sum`,
    login: false,
  })
}

// Prefixes are per thread, including replay between command and final answer.
// Array brackets stay with fresh bytes. All sizes are reserialized JSON UTF-8,
// excluding HTTP framing. The full request already includes input and tools.
function measure(rows, jobs) {
  const previous = new Map()
  let requestBytes = 0,
    inputBytes = 0,
    replayBytes = 0,
    toolBytes = 0,
    requests = 0,
    crossProject = 0
  for (const { pair, thread, project } of rows) {
    for (const request of pair) {
      const prior = previous.get(thread) ?? []
      assert.deepEqual(request.input.slice(0, prior.length), prior)
      replayBytes += bytes(prior) - 2
      previous.set(thread, request.input)
      requests++
      requestBytes += bytes(request)
      inputBytes += bytes(request.input)
      toolBytes += bytes(request.tools)
      // Check the full body for a foreign checkout, roster, file or Relay ID.
      const serialized = JSON.stringify(request)
      if (
        jobs.some(
          ({ p, w, label }) =>
            p !== project &&
            [p.cwd, p.id, w.id, w.name, label + '-'].some((marker) => serialized.includes(marker)),
        )
      )
        crossProject++
    }
  }
  const totals = {
    requests,
    requestBytes,
    inputBytes,
    newBytes: inputBytes - replayBytes,
    replayBytes,
    toolBytes,
  }
  const verified = rows.filter((r) => r.accepted).length
  return {
    ...totals,
    verified,
    failures: rows.length - verified,
    crossProject,
    perVerified: verified
      ? Object.fromEntries(Object.entries(totals).map(([k, n]) => [k, n / verified]))
      : null,
  }
}

test(
  'ten matched file reconciliations and same-thread follow-ups across API, Web and QA',
  { timeout: 90000 },
  async (t) => {
    const { c, root, requests } = await isolated(t, respond)
    const db = new Store(':memory:')
    t.after(() => db.close())
    const relay = new Coordinator(db, c)
    const act = (type, data) => relay.action({ type, key: id(), ...data })
    const jobs = []
    for (const name of projects) {
      const cwd = join(root, name)
      execFileSync('git', ['init', '--quiet', '-b', 'main', cwd])
      const project = await act('open', { cwd })
      const p = relay.projects.find((p) => p.id === project)
      for (let i = 1; i <= (name === 'API' ? 4 : 3); i++) {
        const label = name + i
        const worker = await act('worker', { project, name: name + '-bin' + i, role: 'Inventory analyst' })
        const batch = jobs.length + 1
        writeFileSync(join(cwd, label + '-1.txt'), `${100 * batch}\n-17\n8\n`)
        writeFileSync(join(cwd, label + '-2.txt'), `${13 + batch}\n-2\n`)
        jobs.push({ p, w: p.workers.find((w) => w.id === worker), label, batch })
      }
    }
    const events = []
    c.on('event', (packet) => {
      if (['turn/started', 'turn/completed', 'thread/tokenUsage/updated'].includes(packet.method))
        events.push(packet)
    })
    const rpc = t.mock.method(c, 'rpc')
    const threads = new Set()
    const { workspaceCapacity } = relay.snapshot()
    const summary = { provenance: 'scripted', schedule: 'serial', workspaceLimit: workspaceCapacity.limit }
    let nativeTools
    function checkRequests({ pair, title }, managed, first, w, task) {
      for (const request of pair) {
        summary.model ??= request.model
        summary.effort ??= request.reasoning.effort
        assert.equal(request.model, summary.model)
        assert.equal(request.reasoning.effort, summary.effort)
        const native = request.tools.filter((tool) => !relayTool(tool))
        nativeTools ??= native
        assert.deepEqual(native, nativeTools)
        assert.equal(request.tools.some(relayTool), managed)
        assert.equal(lastText(request.input, 'user'), title)
        assert.equal(lastText(request.input, 'assistant'), first)
        if (managed) {
          const marker = activeMarker(request.input)
          assert.deepEqual([marker.worker, marker.task, marker.attempt], [w.id, task.id, task.attempts[0].id])
        } else assert.doesNotMatch(JSON.stringify(request.input), /<relayActive>/)
      }
    }
    // No partial comparison if an assertion, command or transport fails.
    let complete = false
    t.after(() => {
      if (!complete)
        t.diagnostic(
          'incomplete ' +
            JSON.stringify({
              requests: requests.length,
              starts: events.filter((e) => e.method === 'turn/started').length,
              perVerified: null,
              tokens: null,
            }),
        )
    })
    async function run(managed) {
      const rows = []
      const firstEvent = events.length,
        firstCall = rpc.mock.calls.length
      let wallMs = 0
      for (const { p, w, label, batch } of jobs) {
        const { cwd } = p
        const start = performance.now()
        const config = options(cwd)
        delete config.developerInstructions
        let thread = managed ? undefined : (await c.rpc('thread/start', config)).thread.id
        const turns = []
        for (const step of [1, 2]) {
          const file = label + '-' + step
          const path = join(cwd, file + '.sum')
          assert.ok(!existsSync(path))
          const title = `Sum ${file}.txt. Start with ${step === 1 ? 'zero' : 'your previous answer'}. Write the integer to ${file}.sum and return only that integer.`
          const expected = String(step === 1 ? 100 * batch - 9 : 101 * batch + 2)
          const offset = requests.length
          let task, turn
          if (managed) {
            const key = await act('task', { project: p.id, worker: w.id, title })
            task = p.tasks.find((row) => row.id === key)
            await until(() => !w.run && task.status === 'completed', file)
            thread ??= w.codex
            assert.equal(w.codex, thread)
            assert.equal(task.attempts.length, 1)
            turn = task.attempts[0].turn
            assert.equal(task.result, expected)
          } else {
            turn = (await c.rpc('turn/start', { threadId: thread, cwd, input: input(title) })).turn.id
            await until(
              () =>
                events.some(
                  (e) =>
                    e.method === 'turn/completed' &&
                    e.params.threadId === thread &&
                    e.params.turn.id === turn,
                ),
              file,
            )
          }
          const pair = requests.slice(offset)
          const row = { pair, thread, project: p, turn, expected, title, path }
          turns.push(row)
          rows.push(row)
          assert.equal(readFileSync(path, 'utf8'), expected + '\n')
          checkRequests(row, managed, step === 1 ? undefined : turns[0].expected, w, task)
        }
        wallMs += performance.now() - start
        assert.ok(!threads.has(thread))
        threads.add(thread)
        const history = await c.history(thread)
        assert.equal(history.length, 2)
        for (const [i, { items, id, status }] of history.entries()) {
          const row = turns[i]
          assert.deepEqual([id, status], [row.turn, 'completed'])
          const texts = (type) => items.filter((x) => x.type === type)
          assert.deepEqual(
            texts('userMessage').flatMap((x) => x.content.map((c) => c.text)),
            [row.title],
          )
          assert.deepEqual(
            texts('agentMessage').map((x) => x.text),
            [row.expected],
          )
          const commands = texts('commandExecution')
          assert.equal(commands.length, 1)
          assert.equal(commands[0].cwd, cwd)
          assert.equal(commands[0].exitCode, 0)
          assert.equal(commands[0].id, row.pair.at(-1).input.at(-1).call_id)
          assert.equal(readFileSync(row.path, 'utf8'), row.expected + '\n')
          row.accepted = true
          unlinkSync(row.path)
        }
      }
      const calls = (method) => rpc.mock.calls.slice(firstCall).filter((call) => call.arguments[0] === method)
      const bindings = await Promise.all(calls('thread/start').map((call) => call.result))
      assert.deepEqual(
        bindings.map((b) => b.thread.id),
        rows.filter((_, i) => i % 2 === 0).map((r) => r.thread),
      )
      for (const [i, b] of bindings.entries()) {
        assert.equal(b.cwd, jobs[i].p.cwd)
        assert.equal(b.thread.modelProvider, 'relay_mock')
        assert.equal(b.approvalPolicy, 'on-request')
        assert.equal(b.approvalsReviewer, 'user')
        assert.equal(b.sandbox.type, 'workspaceWrite')
        assert.equal(b.sandbox.networkAccess, false)
      }
      const packets = events.slice(firstEvent)
      const usage = coordinationUsage(packets, { provenance: 'scripted' })
      const starts = packets.filter((e) => e.method === 'turn/started')
      const metrics = measure(rows, jobs)
      const submissions = calls('turn/start').map(({ arguments: [, params] }) => [
        params.threadId,
        params.input[0].text,
      ])
      const report = {
        ...metrics,
        starts: starts.length,
        startRPCs: submissions.length,
        duplicateStarts: submissions.length - new Set(submissions.map((x) => JSON.stringify(x))).size,
        retries: rows.reduce((n, r) => n + Math.max(0, r.pair.length - 2), 0),
        tokens: usage.tokens,
        reportedTurns: usage.reportedTurns,
        timing: { wallMs: Math.round(wallMs) },
      }
      t.diagnostic((managed ? 'relay ' : 'direct ') + JSON.stringify(report))
      assert.deepEqual(
        starts.map((e) => [e.params.threadId, e.params.turn.id]),
        rows.map((r) => [r.thread, r.turn]),
      )
      assert.deepEqual(
        submissions,
        rows.map((r) => [r.thread, r.title]),
      )
      assert.equal(report.startRPCs, 20)
      assert.equal(report.verified, 20)
      assert.equal(report.duplicateStarts + report.retries + report.crossProject, 0)
      assert.equal(usage.turns, 20)
      assert.equal(usage.invalidEvents, 0)
      assert.equal(usage.tokens, null)
      assert.equal(usage.reportedTurns, 0)
      assert.ok(rows.every((row) => row.pair.length === 2))
      return report
    }
    const managed = await run(true)
    const direct = await run(false)
    assert.equal(requests.length, managed.requests + direct.requests)
    assert.equal(threads.size, 20)
    assert.ok(jobs.every(({ p }) => !p.issues.length && !p.messages.length))
    assert.ok(summary.model && summary.effort)
    complete = true
    t.diagnostic(
      'relay-efficiency-ten ' +
        JSON.stringify({
          ...summary,
          extraPerVerified: Object.fromEntries(
            Object.keys(direct.perVerified).map((k) => [k, (managed[k] - direct[k]) / managed.verified]),
          ),
        }),
    )
  },
)
