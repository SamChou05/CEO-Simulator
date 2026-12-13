// Installed Codex, two disposable homes, one checkout and a scripted loopback.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workSignals } from '../src/overview/waits.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const goal = 'How many boxes are needed for 48 items?'
const question = 'How many items fit in one box?'
const answer = 'Pack 12 items per box.'
const users = ({ input }) =>
  input.filter((row) => row.role === 'user').flatMap((row) => row.content.map((part) => part.text))

test(
  'a linked reply waits for the offline asking profile and resumes its thread exactly once',
  { timeout: 25000 },
  async (t) => {
    const release = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, (body, n) => {
      const prompt = users(body).at(-1)
      if (n === 1) {
        assert.equal(prompt, goal)
        return tool('relay_send', { to: 'Packing', kind: 'question', text: question })
      }
      if (prompt?.startsWith('Relay question from Shipping ')) {
        assert.ok(prompt.endsWith(question))
        return release.promise
      }
      if (body.input.at(-1).type === 'function_call_output') return 'Waiting for the box size.'
      assert.match(prompt, /^Relay message from Packing /)
      assert.ok(prompt.endsWith(answer))
      return '4 boxes.'
    })
    const home = join(root, 'packing-home')
    mkdirSync(home)
    copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
    const work = new Codex({ home })
    const order = [
      { id: 'default', name: 'Default' },
      { id: 'work', name: 'Work' },
    ]
    const pool = new CodexPool([
      { ...order[0], client: c },
      { ...order[1], client: work },
    ])
    const cwd = temporaryRepository(t)
    const db = new Store(join(cwd, '.git', 'trial.sqlite'))
    t.after(() => db.close())
    db.save(makeProject('Warehouse', cwd, 'main'))
    try {
      await pool.connect()
      assert.notEqual(c.proc.pid, work.proc.pid)
      // Only quota is synthetic at the RPC boundary. Never ask a provider for it.
      for (const [client, usedPercent] of [
        [c, 17],
        [work, 82],
      ]) {
        const rpc = client.rpc.bind(client)
        t.mock.method(client, 'rpc', async (method, params) =>
          method === 'account/rateLimits/read'
            ? { rateLimits: { primary: { usedPercent } } }
            : rpc(method, params),
        )
      }
      const starts = []
      pool.on('event', ({ method, params }) => {
        if (method === 'turn/started') starts.push([params.threadId, params.turn.id])
      })
      const relay = new Coordinator(db, pool)
      const [p] = relay.projects
      const act = (type, data) => relay.action({ project: p.id, type, key: id(), ...data })
      const quota = async (accountId) => {
        const result = await act('readQuota', { accountId })
        return result.status === 'ok' ? result.buckets[0].windows[0].usedPercent : result.status
      }
      const signals = () => {
        const s = relay.snapshot()
        return workSignals(s.projects, Date.now(), s)
      }
      const shipping = await act('worker', { name: 'Shipping', role: 'Planner' })
      const packing = await act('worker', { name: 'Packing', role: 'Specialist', accountId: 'work' })
      await act('accountRecommendations', { order, expectedRevision: 0 })
      const key = await act('task', { worker: shipping, title: goal })
      const [task] = p.tasks
      const [a, b] = p.workers
      await until(
        () => task.status === 'waiting' && !a.run && b.run?.turn && requests.length === 3,
        'question turn on Work',
      )
      const [ask] = p.messages
      assert.deepEqual(
        [ask.from, ask.to, ask.task, ask.state, ask.text],
        [shipping, packing, key, 'received', question],
      )
      const delivered = requests
        .flatMap(users)
        .filter((text) => text.startsWith('Relay question from Shipping '))
      assert.equal(delivered.length, 1)
      assert.ok(delivered[0].startsWith('Relay question from Shipping (ID ' + ask.id + ')'))
      const original = a.codex
      const offline = once(c, 'offline')
      c.close()
      await offline
      release.resolve(answer)
      await until(() => p.messages.length === 2 && !b.run, 'reply queued for the offline profile')
      const [reply, asked] = db.load()[0].messages
      assert.equal(asked.id, ask.id)
      assert.equal(asked.state, 'acted')
      assert.equal(asked.attempts.length, 1)
      assert.equal(asked.attempts[0].accountId, 'work')
      assert.ok(!reply.createdByUser && !asked.actedByUser)
      assert.deepEqual(
        [reply.from, reply.to, reply.replyTo, reply.resume, reply.text, reply.state],
        [packing, shipping, ask.id, key, answer, 'sent'],
      )
      assert.ok(!reply.attempt && !reply.receivedAt)
      assert.equal(task.status, 'queued')
      const rows = signals()
      assert.equal(rows.length, 1)
      const [row] = rows
      assert.equal(row.worker, shipping)
      assert.equal(row.label, 'Account offline')
      assert.deepEqual(row.panel, { kind: 'task', id: key })
      assert.equal(row.compare, undefined)
      assert.deepEqual([await quota('default'), await quota('work')], ['offline', 82])
      assert.deepEqual([starts.length, requests.length], [2, 3])

      // Reconnect only. No copy, resend, queue action or operator-supplied answer.
      await c.connect()
      await until(() => task.status === 'completed' && !a.run, 'original thread resumed')
      const [saved] = db.load()
      const [done] = saved.tasks
      assert.equal(done.result, '4 boxes.')
      assert.equal(done.attempts.length, 2)
      const [first, last] = done.attempts
      assert.equal(a.codex, original)
      assert.equal(pool.accountOf(original), 'default')
      assert.equal(pool.accountOf(b.codex), 'work')
      assert.deepEqual(starts, [
        [original, first.turn],
        [b.codex, asked.attempts[0].turn],
        [original, last.turn],
      ])
      assert.equal(saved.messages.length, 2)
      const [received] = saved.messages
      assert.equal(received.id, reply.id)
      assert.equal(received.attempt, last.id)
      assert.ok(received.receivedAt)
      assert.equal(requests.length, 4)
      const resumed = users(requests[3])
      assert.ok(resumed.includes(goal))
      assert.ok(resumed.at(-1).startsWith('Relay message from Packing (ID ' + reply.id + ')'))
      assert.equal(resumed.join('\n').split(answer).length - 1, 1)
      assert.equal(activeMarker(requests[3].input).attempt, last.id)
      assert.deepEqual(signals(), [])
      assert.deepEqual([await quota('default'), await quota('work')], [17, 82])
      assert.deepEqual(
        [shipping, packing].map((w) => saved.usage.workers['worker:' + w].turns),
        [2, 1],
      )
      assert.equal(row.reply?.id, reply.id)
      assert.equal(row.reply.question, ask.id)
    } finally {
      release.resolve('Stopped.')
      const exits = [c, work].filter((client) => client.proc).map((client) => once(client.proc, 'exit'))
      pool.close()
      await Promise.all(exits)
    }
  },
)
