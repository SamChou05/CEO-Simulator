// Optional protocol checks: node --test test/codex.integration.mjs
// Uses the installed CLI against a loopback Responses fixture. No existing
// threads, credentials, repositories, or model service are involved.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { Codex, options, input, tools, toolResult, contextEntries } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

async function until(ready, description) {
  const limit = Date.now() + 5000
  while (!ready()) {
    assert.ok(Date.now() < limit, 'Timeout waiting for ' + description)
    await wait(10)
  }
}
const tool = (name, args) => ({ name, arguments: JSON.stringify(args) })
async function isolated(t, respond) {
  const root = realpathSync(mkdtempSync(resolve(tmpdir(), 'relay-offline-')))
  const env = process.env
  const requests = []
  const errors = []
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(404)
      res.end()
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks))
    requests.push(body)
    const count = requests.length
    let answer
    try {
      answer = await respond(body, count)
    } catch (err) {
      errors.push(err)
      res.writeHead(400)
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const responseId = 'resp_' + count
    const item =
      typeof answer === 'string'
        ? {
            type: 'message',
            id: 'msg_' + count,
            status: 'completed',
            role: 'assistant',
            content: [{ type: 'output_text', text: answer, annotations: [] }],
            phase: 'final_answer',
          }
        : {
            type: 'function_call',
            id: 'fn_' + count,
            ...answer,
            call_id: 'call_' + count,
            status: 'completed',
          }
    function send(type, data) {
      res.write('data: ' + JSON.stringify({ type, ...data }) + '\n\n')
    }
    send('response.created', { response: { id: responseId, status: 'in_progress' } })
    send('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', content: [] },
    })
    send('response.output_item.done', { output_index: 0, item })
    send('response.completed', {
      response: {
        id: responseId,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      },
    })
    res.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/v1'
  process.env = {
    PATH: env.PATH,
    HOME: root,
    CODEX_HOME: root,
    TMPDIR: root,
    OPENAI_BASE_URL: endpoint,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1',
  }
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: root })
  writeFileSync(
    resolve(root, 'config.toml'),
    `
model = "gpt-5.2"
model_provider = "relay_mock"
[model_providers.relay_mock]
name = "Relay mock"
base_url = "${endpoint}"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
supports_websockets = false
requires_openai_auth = false
`,
  )
  const c = new Codex()
  t.after(async () => {
    const stopped = c.proc ? once(c.proc, 'exit') : Promise.resolve()
    c.close()
    await stopped
    server.close()
    server.closeAllConnections()
    process.env = env
    rmSync(root, { recursive: true, force: true })
    assert.deepEqual(errors, [])
  })
  await c.connect()
  const { thread } = await c.rpc('thread/start', { ...options(root), dynamicTools: tools })
  assert.equal(thread.modelProvider, 'relay_mock')
  return { root, c, threadId: thread.id, requests }
}

test(
  'Codex discovers Relay tools, executes a synthetic tool call and resumes a saved thread',
  { timeout: 20000 },
  async (t) => {
    const { c, threadId, requests, root } = await isolated(t, (_, count) =>
      count === 1 ? tool('relay_team', {}) : 'OK',
    )
    const done = new Promise((resolve) =>
      c.on('event', ({ method, params: q }) => {
        if (method === 'turn/completed') resolve(q.turn)
      }),
    )
    const invocations = []
    c.on('request', (packet) => {
      invocations.push(packet)
      c.answer(packet.id, toolResult({ team: ['Alex'] }))
    })
    const additionalContext = contextEntries('START' + 'X'.repeat(9500) + 'END')
    await c.rpc('turn/start', {
      threadId,
      input: input('Check Relay tools'),
      clientUserMessageId: crypto.randomUUID(),
      additionalContext,
    })
    assert.equal((await done).status, 'completed')
    const text = JSON.stringify(requests[0].input)
    assert.equal(text.match(/X{100,}/g).join('').length, 9500)
    assert.equal(requests.length, 2)
    assert.deepEqual(
      requests[0].tools.filter((x) => x.name?.startsWith('relay_')).map((x) => x.name),
      tools.map((x) => x.name),
    )
    assert.equal(invocations[0].method, 'item/tool/call')
    assert.equal(invocations[0].params.tool, 'relay_team')
    await c.rpc('thread/name/set', { threadId, name: 'Mock' })
    const turns = await c.history(threadId)
    assert.equal(turns[0].items.at(-1).text, 'OK')
    const fork = await c.rpc('thread/fork', {
      threadId,
      ...options(root),
      excludeTurns: true,
      deferGoalContinuation: true,
    })
    assert.notEqual(fork.thread.id, threadId)
    await c.rpc('thread/archive', { threadId })
    await c.rpc('thread/unarchive', { threadId })
    const resumed = await c.rpc('thread/resume', { threadId, ...options(root), excludeTurns: true })
    assert.equal(resumed.thread.id, threadId)
  },
)

test(
  'a lead delegates, answers a peer, waits for a developer decision and reviews one result',
  { timeout: 20000 },
  async (t) => {
    let p
    let leadCalls = 0,
      childCalls = 0,
      questionCalls = 0,
      answerCalls = 0
    const { c, root, requests } = await isolated(t, async (body) => {
      const latest = JSON.stringify(body.input.findLast((item) => item.role === 'user'))
      if (latest.includes('Launch login')) {
        switch (++leadCalls) {
          case 1:
            return tool('relay_delegate', {
              to: 'Worker',
              role: 'Backend',
              goal: 'Build sessions',
              context: 'Keep existing users',
              expected: 'Expiry rules',
              files: 'sessions.ts',
            })
          case 2:
            return 'Waiting for the backend worker.'
          case 3:
            assert.match(JSON.stringify(body.input), /seven-day expiry/)
            return 'Reviewed the session result.'
        }
      }
      if (latest.includes('Build sessions')) {
        switch (++childCalls) {
          case 1:
            await until(() => p.tasks[0].status === 'waiting', 'the lead to wait')
            return tool('relay_send', { to: 'Lead', kind: 'question', text: 'Which route?' })
          case 2:
            return 'Waiting for the route.'
        }
      }
      if (latest.includes('Relay question from Worker')) {
        switch (++questionCalls) {
          case 1:
            await until(() => p.tasks[1].status === 'waiting', 'the worker to wait')
            const q = p.messages.find((m) => m.kind === 'question')
            assert.ok(latest.includes(q.id))
            return tool('relay_send', { to: 'Worker', kind: 'message', text: 'Use /session', replyTo: q.id })
          case 2:
            return 'Sent the route.'
        }
      }
      if (latest.includes('Relay message from Lead')) {
        switch (++answerCalls) {
          case 1:
            assert.match(latest, /Use \/session/)
            return tool('relay_ack', { id: p.messages[0].id, result: 'The new handler uses /session' })
          case 2:
            return tool('relay_decide', {
              question: 'Choose expiry',
              reason: 'Sign-in length depends on the policy.',
              recommendation: 'Use seven days',
            })
          case 3:
            assert.match(JSON.stringify(body.input), /Approve seven days/)
            return 'Implemented seven-day expiry.'
        }
      }
      throw new Error('Unexpected synthetic input ' + latest.slice(0, 300))
    })
    const db = new Store(':memory:')
    const instance = new Coordinator(db, c)
    p = makeProject('Project', root, 'main')
    instance.projects.push(p)
    const turns = []
    c.on('event', (packet) => {
      if (packet.method === 'turn/started') turns.push(packet.params.threadId)
    })
    const action = (type, data) => instance.action({ type, key: id(), project: p.id, ...data })
    const worker = await action('worker', { name: 'Lead', role: 'Owner', lead: true })
    await action('limits', { workerLimit: 2 })
    await action('task', { worker, title: 'Launch login' })
    await until(() => p.issues.some((i) => !i.closed), 'the developer decision')
    assert.equal(p.issues[0].kind, 'question', p.issues[0].reason)
    assert.equal(p.tasks[0].status, 'waiting')
    assert.equal(p.tasks[1].status, 'blocked')
    assert.equal(p.messages.length, 2)
    assert.ok(p.messages.every((m) => m.state === 'acted'))
    await action('resolve', { id: p.issues[0].id, answer: 'Approve seven days' })
    await until(() => p.tasks.every((task) => task.status === 'completed'), 'both tasks to finish')
    assert.equal(p.tasks.length, 2)
    assert.equal(p.workers.length, 2)
    assert.notEqual(p.workers[0].codex, p.workers[1].codex)
    assert.equal(p.tasks[1].parent, p.tasks[0].id)
    assert.equal(p.tasks[0].result, 'Reviewed the session result.')
    assert.equal(p.notes.length, 1)
    assert.equal(requests.length, 10)
    assert.equal(turns.length, 5)
    assert.equal(turns.filter((k) => k === p.workers[0].codex).length, 3)
    assert.equal(turns.filter((k) => k === p.workers[1].codex).length, 2)
  },
)

test(
  'CLI disconnect during a decision expires the old request and resumes the same thread only on confirmation',
  { timeout: 20000 },
  async (t) => {
    const { c, root, requests } = await isolated(t, (_, n) => {
      if (n === 1)
        return tool('relay_decide', {
          question: 'Approve a change?',
          reason: 'A consequential choice',
          recommendation: 'Review first',
        })
      if (n === 2) return tool('relay_note', { text: 'Recovered prior state' })
      return 'Recovered without replaying the change.'
    })
    const db = new Store(':memory:')
    const instance = new Coordinator(db, c)
    const p = makeProject('Recovery', root, 'main')
    instance.projects.push(p)
    const action = (type, data) => instance.action({ type, key: id(), project: p.id, ...data })
    const worker = await action('worker', { name: 'Owner', role: 'Developer' })
    const key = await action('task', { worker, title: 'Evaluate change' })
    await until(() => p.issues.length, 'initial decision')
    const original = p.workers[0].codex
    const old = p.issues[0]
    assert.equal(old.kind, 'question')
    const stopped = once(c, 'offline')
    c.close()
    await stopped
    const recovery = p.issues[0]
    assert.equal(recovery.kind, 'interrupted')
    assert.equal(recovery.task, key)
    assert.equal(old.closed, 'Expired')
    await c.connect()
    await wait(50)
    assert.equal(requests.length, 1)
    await assert.rejects(action('resolve', { id: old.id, answer: 'Approve' }))
    await action('resolve', { id: recovery.id, answer: 'Resume' })
    await until(
      () => p.tasks[0].status === 'completed' || p.issues.some((i) => !i.closed),
      'resumed assignment',
    )
    assert.equal(p.tasks[0].status, 'completed', p.issues[0]?.reason)
    assert.equal(p.workers[0].codex, original)
    assert.equal(p.tasks.length, 1)
    assert.equal(p.notes[0].text, 'Recovered prior state')
    assert.equal(requests.length, 3)
  },
)
