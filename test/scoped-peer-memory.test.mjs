import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { handleCodexRequest } from '../server/codex-requests.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

// One disposable file, a new connection and transport on each boot.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-peer-memory-'))
  const seed = makeProject('Release', dir, 'main')
  seed.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  let db, c, p, client
  t.after(() => {
    db?.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const starts = []
  const steers = []
  async function boot() {
    db?.close()
    db = new Store(join(dir, 'trial.sqlite'))
    if (!c) db.save(seed)
    client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, args) {
        if (method === 'turn/start') {
          starts.push(args)
          return { turn: { id: id() } }
        }
        if (method === 'turn/steer') steers.push(args.threadId)
        return {}
      },
    })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async (_, w) => {
      w.codex ??= w.id
    }
    p = c.projects[0]
    client.emit('ready')
    await flush()
  }
  const worker = (key) => p.workers.find((w) => w.id === key)
  async function act(type, data) {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  async function tool(key, tool, args) {
    const w = worker(key)
    const replies = []
    client.answer = (_, r) => replies.push(r)
    client.send = (r) => assert.fail(r.error.message)
    await handleCodexRequest(c, {
      id: id(),
      method: 'item/tool/call',
      params: { tool, arguments: args, threadId: w.codex, turnId: w.run.turn, callId: id() },
    })
    await flush()
    assert.equal(replies.length, 1)
    const [reply] = replies
    assert.ok(reply.success, JSON.stringify(reply))
    return JSON.parse(reply.contentItems[0].text)
  }
  async function finish(key, text) {
    const w = worker(key)
    if (text)
      client.emit('event', {
        method: 'item/completed',
        params: {
          threadId: w.codex,
          turnId: w.run.turn,
          item: { type: 'agentMessage', id: id(), phase: 'final_answer', text },
        },
      })
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  return {
    boot,
    act,
    tool,
    finish,
    starts,
    steers,
    task: (key) => p.tasks.find((t) => t.id === key),
    message: (key) => p.messages.find((m) => m.id === key),
    view: () => c.snapshot().projects[0],
    lookups: () =>
      db
        .history(p)
        .filter((e) => e.kind === 'lookup')
        .reverse(),
  }
}

// Scripted consumer, not a model evaluation. Never guess from recency,
// teammate identity or the position of an endpoint in the lookup results.
function productionEndpoint(matches) {
  const paths = matches.map(({ text }) => text.match(/Production uses (\/\w+)$/)?.[1]).filter(Boolean)
  return paths.length === 1 ? paths[0] : null
}

const refs = (rows) => rows.map(({ id, revision }) => ({ id, revision }))
const title = 'Which endpoint?'

async function recordDecisions({ act, tool, finish, starts, message, task, view }, scoped) {
  const assignment = await act('task', { worker: 'A', title: 'Connect staging and production' })
  const questions = []
  for (const to of ['B', 'C']) {
    await act('task', { worker: to, title: to === 'B' ? 'Review staging' : 'Review production' })
    const sent = await tool('A', 'relay_send', { to, kind: 'question', text: title })
    questions.push(sent.message)
  }
  const finding = await tool('B', 'relay_send', {
    to: 'A',
    kind: 'message',
    defer: true,
    text: 'Sample data ready',
  })
  for (const key of ['A', 'B', 'C']) await finish(key)
  assert.equal(message(finding.message).state, 'sent')
  assert.equal(task(assignment).status, 'waiting')

  // Production is deliberately older than the staging rule.
  const answers = scoped ? ['Staging uses /blue', 'Production uses /red'] : ['Use /blue', 'Use /red']
  for (const n of [1, 0]) {
    const issue = view().issues.find((i) => i.peerQuestion && i.message === questions[n])
    assert.equal(issue.task, assignment)
    assert.equal(issue.title, title)
    assert.ok(issue.answerVersion)
    await act('resolve', { id: issue.id, expectedAnswerVersion: issue.answerVersion, answer: answers[n] })
  }
  assert.equal(starts.at(-1).threadId, 'A')
  const deferred = JSON.parse(groupText(starts.at(-1).additionalContext, 'relayDeferred'))
  assert.deepEqual(
    deferred.map((m) => [m.id, m.text]),
    [[finding.message, 'Sample data ready']],
  )
  await finish('A')
  const {
    notes: [blue, red],
    issues,
  } = view()
  assert.deepEqual(
    [blue.issue, red.issue].map((id) => issues.find((i) => i.id === id).message),
    questions,
  )
  const original = [blue, red].map((n) => ({ id: n.id, revision: 1 }))
  return { blue, red, original, questions, expected: answers.map((answer) => title + ' ' + answer) }
}

for (const scoped of [false, true]) {
  const scenario = scoped ? 'apply explicit production scope' : 'leave unscoped answers ambiguous'
  test('peer memory after restart · ' + scenario, async (t) => {
    const f = fixture(t)
    const { boot, act, tool, finish, starts, steers, task, message, view, lookups } = f
    await boot()
    const { blue, red, original, questions, expected } = await recordDecisions(f, scoped)
    await boot()

    async function fresh(name, texts, versions) {
      const worker = await act('worker', { name, role: 'Integrator' })
      const key = await act('task', { worker, title: 'Prepare production configuration' })
      const args = starts.at(-1)
      assert.equal(args.threadId, worker)
      const body = groupText(args.additionalContext)
      const brief = JSON.parse(body.split('Shared brief: ')[1].split('\n')[0])
      assert.deepEqual(brief.decisions, texts)
      assert.deepEqual(task(key).attempts[0].brief.decisions, versions)
      const { matches } = await tool(worker, 'relay_lookup', { query: 'endpoint', kind: 'decision' })
      assert.deepEqual(
        matches.map((m) => m.text),
        texts,
      )
      assert.deepEqual(refs(matches), versions)
      return { worker, key, endpoint: productionEndpoint(matches) }
    }

    const first = await fresh('D', expected, original)
    const d = first.worker
    // Only the timeout is missing from the scoped decisions. Both scripts
    // ask exactly the same question, varying only the saved guidance.
    const miss = await tool(d, 'relay_lookup', { query: 'timeout' })
    assert.deepEqual(miss.matches, [])
    const timeout = 'Which timeout should production use?'
    const q = await tool(d, 'relay_send', { kind: 'question', to: 'C', text: timeout })
    await finish(d)
    assert.equal(task(first.key).status, 'waiting')
    const request = starts.at(-1).input[0].text
    assert.ok(request.includes(q.message) && request.includes(timeout))
    const reply = await tool('C', 'relay_send', {
      to: d,
      kind: 'message',
      replyTo: q.message,
      text: 'Use 2500 ms.',
    })
    await finish('C')
    const resumed = starts.at(-1)
    assert.equal(resumed.threadId, d)
    assert.equal(message(reply.message).resume, first.key)
    const input = resumed.input[0].text
    assert.ok(input.includes(reply.message))
    const durations = [...input.matchAll(/Use (\d+) ms\./g)]
    assert.equal(durations.length, 1)
    const config = { endpoint: first.endpoint, timeoutMs: Number(durations[0][1]) }
    await tool(d, 'relay_ack', { id: reply.message, result: 'Applied timeout' })
    await finish(d, JSON.stringify(config))

    // Current guidance changes. The saved output and its two
    // historical dispatch receipts must survive a cold read unchanged.
    const updated = title + ' ' + (scoped ? 'Production uses /green' : 'Use /green')
    await act('note', { id: red.id, expectedRevision: 1, text: updated })
    await act('deleteNote', { id: blue.id, expectedRevision: 1 })
    await boot()
    const revised = [{ id: red.id, revision: 2 }]
    const second = await fresh('E', [updated], revised)
    assert.equal(second.endpoint, scoped ? '/green' : null)
    assert.doesNotMatch(JSON.stringify(starts.at(-1)), /\/blue|\/red|2500 ms|Sample data ready/)
    await finish(second.worker)
    await boot()

    const saved = task(first.key)
    assert.equal(saved.status, 'completed')
    assert.deepEqual(JSON.parse(saved.result), { endpoint: scoped ? '/red' : null, timeoutMs: 2500 })
    assert.deepEqual(
      saved.attempts.map((a) => a.brief.decisions),
      [original, original],
    )
    assert.deepEqual(
      lookups().map((e) => [e.worker, e.lookupOwner.attempt, refs(e.lookup.entries)]),
      [
        [d, saved.attempts[0].id, original],
        [d, saved.attempts[0].id, []],
        [second.worker, task(second.key).attempts[0].id, revised],
      ],
    )
    const { messages, issues, notes } = view()
    assert.ok(notes.some((n) => n.id === blue.id && n.withdrawn && n.revision === 2))
    assert.deepEqual(
      messages
        .filter((m) => m.kind === 'question')
        .reverse()
        .map((m) => [m.from, m.to, m.text]),
      [
        ['A', 'B', title],
        ['A', 'C', title],
        [d, 'C', timeout],
      ],
    )
    assert.equal(messages.length, 7) // three questions, three replies and one deferred finding
    assert.equal(message(q.message).state, 'acted')
    assert.equal(message(reply.message).attempt, saved.attempts[1].id)
    assert.equal(message(reply.message).state, 'acted')
    // No human forwarding. Only the two original questions got developer answers.
    assert.deepEqual(
      messages.filter((m) => m.createdByUser).map((m) => m.replyTo),
      questions,
    )
    assert.equal(issues.filter((i) => !i.closed).length, 0)
    assert.deepEqual(steers, ['B', 'C'])
    assert.deepEqual(
      starts.map((s) => s.threadId),
      ['A', 'B', 'C', 'A', d, 'C', d, second.worker],
    )
  })
}
