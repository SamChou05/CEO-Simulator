// Installed CLI with a disposable home, SQLite file, Git repository and loopback provider.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const policyQuestion = 'How many records should each export page hold?'
const countQuestion = 'What is the verified record count for the nightly export?'
const finding = 'CSV header excluded from record totals · verified 🧪'
const assignA = 'Confirm the export policy and pass along the routine CSV finding.'
const assignB = 'Calculate page count and records on the final page for the nightly export.'
const parts = (input, role) =>
  input.filter((x) => x.role === role).flatMap((x) => x.content.map((p) => p.text))

function context(input) {
  // A resumed native thread may also carry an older context in its history.
  const active = activeMarker(input).groups.relayBody
  const body = parts(input, 'developer').filter((text) => text.startsWith('<' + active.id + 'p'))
  return providerGroup(body.slice(-active.parts), 'relayBody', active)
}

function pageSize(input) {
  const brief = JSON.parse(context(input).split('Shared brief: ')[1].split('\n')[0])
  const rules = brief.decisions.filter((d) => d.startsWith(policyQuestion + ' '))
  assert.equal(rules.length, 1)
  return Number(rules[0].match(/Use (\d+) records per page\./)[1])
}

// Only the provider request supplies the two operands. The barrier lets B end
// its question turn before C replies, regardless of machine speed.
function script(waitForB) {
  let writer = 0,
    builder = 0,
    auditor = 0,
    resumed = 0
  let result
  return async ({ input }) => {
    const user = parts(input, 'user').at(-1)
    if (user === assignA) {
      switch (++writer) {
        case 1:
          return tool('relay_decide', {
            question: policyQuestion,
            reason: 'Page sizes are part of the export contract.',
            recommendation: 'Use 20.',
          })
        case 2:
          return tool('relay_send', { to: 'B', kind: 'message', text: finding, defer: true })
        case 3:
          return 'Export policy recorded.'
      }
    }
    if (user === assignB) {
      switch (++builder) {
        case 1: {
          assert.ok(pageSize(input) > 0)
          assert.doesNotMatch(JSON.stringify(input), /Verified nightly record count/)
          assert.doesNotMatch(context(input), /CSV header excluded/)
          const refs = JSON.parse(
            providerGroup(parts(input, 'user'), 'relayDeferred', activeMarker(input).groups.relayDeferred),
          )
          assert.equal(refs.length, 1)
          assert.equal(refs[0].from, 'A')
          assert.equal(refs[0].text, finding)
          return tool('relay_ack', { id: refs[0].id, result: 'Count data rows only.' })
        }
        case 2:
          return tool('relay_send', { to: 'C', kind: 'question', text: countQuestion })
        case 3:
          return 'Waiting for the verified record count.'
      }
    }
    if (user.startsWith('Relay question from B ')) {
      switch (++auditor) {
        case 1: {
          assert.ok(user.endsWith(countQuestion))
          const replyTo = user.match(/\(ID ([^)]+)\)/)[1]
          const count = context(input).match(/Verified nightly record count: (\d+)/)[1]
          await waitForB()
          return tool('relay_send', { to: 'B', kind: 'message', replyTo, text: 'Verified rows: ' + count })
        }
        case 2:
          return 'Count sent directly.'
      }
    }
    if (user.startsWith('Relay message from C ')) {
      switch (++resumed) {
        case 1: {
          const message = user.match(/\(ID ([^)]+)\)/)[1]
          const rows = Number(user.match(/Verified rows: (\d+)/)[1])
          const size = pageSize(input)
          const pages = Math.ceil(rows / size)
          result = JSON.stringify({ pages, lastPage: rows - (pages - 1) * size })
          return tool('relay_ack', { id: message, result: 'Calculated the export layout.' })
        }
        case 2:
          return result
      }
    }
    throw new Error('Unexpected request in scripted export trial')
  }
}

async function stop(client) {
  if (!client.proc) return
  const offline = once(client, 'offline')
  client.close()
  await offline
}

test(
  'a fresh worker reuses a decision after restart and asks only the missing question',
  { timeout: 30000 },
  async (t) => {
    const size = randomInt(21, 40)
    const rows = randomInt(800, 1200)
    let p
    const { root, c, requests } = await isolated(
      t,
      script(() =>
        until(() => p.tasks.find((t) => t.title === assignB)?.status === 'waiting', 'B to wait for C'),
      ),
    )
    const path = join(root, 'trial.sqlite')
    let client = c,
      db = new Store(path)
    db.save(makeProject('Export', root, 'main'))
    const starts = [],
      tools = [],
      bindings = []
    const boot = () => {
      const send = client.send.bind(client)
      client.send = (packet) => {
        if (['thread/start', 'thread/fork', 'thread/resume'].includes(packet.method))
          bindings.push(packet.method)
        if (packet.method === 'turn/start') starts.push(packet.params)
        send(packet)
      }
      client.on('request', ({ method, params }) => {
        if (method === 'item/tool/call') tools.push(params)
      })
      const coordinator = new Coordinator(db, client)
      p = coordinator.projects[0]
      return (type, data) => coordinator.action({ type, key: id(), project: p.id, ...data })
    }
    try {
      let act = boot()
      const a = await act('worker', { name: 'A', role: 'Policy owner' })
      const b = await act('worker', { name: 'B', role: 'Export builder' })
      const auditor = await act('worker', {
        name: 'C',
        role: 'Data auditor',
        instructions: 'Verified nightly record count: ' + rows,
      })
      const first = await act('task', { worker: a, title: assignA })
      await until(() => p.issues.length, 'the policy decision')
      const [issue] = p.issues
      assert.equal(issue.task, first)
      assert.equal(issue.title, policyQuestion)
      assert.equal(issue.kind, 'question')
      const answer = 'Use ' + size + ' records per page.'
      await act('resolve', { id: issue.id, answer })
      await until(() => p.tasks[0].status === 'completed', 'A to finish')
      const [note] = p.notes
      assert.equal(note.worker, a)
      assert.equal(note.decision, true)
      assert.equal(note.issue, issue.id)
      assert.equal(note.text, policyQuestion + ' ' + answer)
      const [routine] = p.messages
      assert.ok(routine.defer && routine.state === 'sent' && !routine.attempt)
      assert.equal(starts.length, 1)
      assert.deepEqual(bindings, ['thread/start'])
      await stop(client)
      db.close()
      db = new Store(path)
      client = new Codex()
      await client.connect()
      act = boot()
      assert.deepEqual(p.notes, [note])
      assert.deepEqual(
        p.messages.map((m) => [m.id, m.state, m.defer]),
        [[routine.id, 'sent', true]],
      )
      const thread = (worker) => p.workers.find((w) => w.id === worker).codex
      assert.ok(!thread(b) && !thread(auditor))
      const second = await act('task', { worker: b, title: assignB })
      const task = p.tasks.find((t) => t.id === second)
      await until(
        () => task.status === 'completed' || p.issues.some((i) => !i.closed),
        'B to calculate pages',
      )
      assert.equal(task.status, 'completed', p.issues.find((i) => !i.closed)?.title)
      await until(() => p.workers.every((w) => !w.run), 'all turns to finish')
      assert.equal(p.messages.length, 3)
      const [reply, question, delivery] = p.messages
      assert.deepEqual([delivery.from, delivery.to, delivery.text], [a, b, finding])
      assert.equal(reply.text, 'Verified rows: ' + rows)
      assert.equal(delivery.id, routine.id)
      assert.deepEqual(task.attempts[0].deferred, [routine.id])
      assert.equal(delivery.attempt, task.attempts[0].id)
      for (const attempt of task.attempts)
        assert.deepEqual(attempt.brief.decisions, [{ id: note.id, revision: 1 }])
      assert.deepEqual(
        [question.from, question.to, question.task, question.text],
        [b, auditor, second, countQuestion],
      )
      assert.deepEqual([reply.from, reply.to, reply.replyTo, reply.resume], [auditor, b, question.id, second])
      assert.ok(p.messages.every((m) => m.state === 'acted'))
      assert.equal(task.attempts.length, 2)
      assert.equal(reply.attempt, task.attempts[1].id)
      assert.deepEqual(bindings, ['thread/start', 'thread/start', 'thread/start'])
      assert.equal(new Set(p.workers.map((w) => w.codex)).size, 3)
      assert.deepEqual(
        starts.map((s) => s.threadId),
        [a, b, auditor, b].map(thread),
      )
      // Verify the answer by partitioning individual records into pages.
      const pages = []
      for (let row = 0; row < rows; row++) {
        if (row % size === 0) pages.push(0)
        pages[pages.length - 1]++
      }
      assert.deepEqual(JSON.parse(task.result), { pages: pages.length, lastPage: pages.at(-1) })
      const questions = tools
        .filter(
          (q) => q.tool === 'relay_decide' || (q.tool === 'relay_send' && q.arguments.kind === 'question'),
        )
        .map((q) => q.arguments.question ?? q.arguments.text)
      assert.deepEqual(questions, [policyQuestion, countQuestion])
      assert.deepEqual(
        p.issues.map((i) => i.closed),
        [answer],
      )
      // JSON byte totals for the RPC and provider boundaries are separate.
      // Provider input includes repeated history on every model request.
      const bytes = (value) => Buffer.byteLength(JSON.stringify(value))
      const total = (items, key) => items.reduce((sum, item) => sum + bytes(item[key]), 0)
      const metrics = {
        repeatedQuestions: questions.length - new Set(questions).size,
        humanForwards: p.messages.filter((m) => m.createdByUser || m.actedByUser || !m.from).length,
        developerDecisions: p.notes.filter((n) => n.decision).length,
        peerQuestions: p.messages.filter((m) => m.kind === 'question').length,
        deferredFindings: p.messages.filter((m) => m.defer).length,
        redundantStarts: starts.length - 4,
        turnStarts: starts.length,
        providerRequests: requests.length,
        relayContextUtf8Bytes: total(starts, 'additionalContext'),
        relayInputUtf8Bytes: total(starts, 'input'),
        providerInputUtf8Bytes: total(requests, 'input'),
        providerRelayTextUtf8Bytes: requests
          .flatMap(({ input }) => [...parts(input, 'developer'), ...parts(input, 'user')])
          .filter((text) => /^<(relayActive>|relayBody|external_relayDeferred)/.test(text))
          .reduce((sum, text) => sum + Buffer.byteLength(text), 0),
        tokenCost: null,
        inference: 'scripted loopback, real token cost unavailable',
      }
      assert.equal(metrics.repeatedQuestions, 0)
      assert.equal(metrics.humanForwards, 0)
      assert.equal(metrics.developerDecisions, 1)
      assert.equal(metrics.peerQuestions, 1)
      assert.equal(metrics.deferredFindings, 1)
      assert.equal(metrics.redundantStarts, 0)
      assert.equal(metrics.providerRequests, 10)
      assert.ok(metrics.relayContextUtf8Bytes > 0 && metrics.relayInputUtf8Bytes > 0)
      assert.ok(metrics.providerRelayTextUtf8Bytes > 0)
      assert.ok(metrics.providerInputUtf8Bytes > metrics.providerRelayTextUtf8Bytes)
      t.diagnostic('relay-context ' + JSON.stringify(metrics))
    } finally {
      await stop(client)
      db.close()
    }
  },
)
