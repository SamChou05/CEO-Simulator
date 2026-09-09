// Two installed Codex app-servers, one shared checkout and a loopback-only provider.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex, input, options } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test(
  'one project runs simultaneous Codex accounts and delivers a peer message to the correct thread',
  { timeout: 25000 },
  async (t) => {
    const write = 'Document the login endpoint'
    const check = 'Check expiration handling'
    const note = 'Also check the documented expiry field.'
    const ack = 'The field matches the API.'
    const writerGate = Promise.withResolvers()
    const checkerGate = Promise.withResolvers()
    const { c, root, requests } = await isolated(t, ({ input }) => {
      const latest = input.findLast((item) => item.role === 'user')?.content[0]?.text
      const output = input.at(-1).type === 'function_call_output'
      if (latest === write) return output ? 'Guide complete.' : writerGate.promise
      if (latest === check) return checkerGate.promise
      assert.match(latest, /Relay message from Writer/)
      assert.ok(latest.includes(note))
      if (output) return 'Follow-up complete.'
      const message = latest.match(/\(ID ([^)]+)\)/)
      assert.ok(message)
      return tool('relay_ack', { id: message[1], result: ack })
    })
    const home = join(root, 'work-home')
    mkdirSync(home)
    copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
    const work = new Codex({ home })
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: c },
      { id: 'work', name: 'Work', client: work },
    ])
    const cwd = temporaryRepository(t)
    const store = new Store(':memory:')
    t.after(() => store.close())
    store.save(makeProject('Sessions', cwd, 'main'))
    try {
      await pool.connect()
      assert.notEqual(c.proc.pid, work.proc.pid)
      for (const client of [c, work]) {
        const { config } = await client.rpc('config/read', {})
        assert.equal(config.model_provider, 'relay_mock')
      }
      const coordinator = new Coordinator(store, pool)
      const [p] = coordinator.projects
      const act = (type, data) => coordinator.action({ type, project: p.id, key: id(), ...data })
      const writer = await act('worker', { name: 'Writer', role: 'Docs' })
      const checker = await act('worker', { name: 'Checker', role: 'QA', accountId: 'work' })
      await act('task', { worker: writer, title: write })
      await act('task', { worker: checker, title: check })
      await until(() => requests.length === 2 && p.workers.every((w) => w.run?.turn), 'both pending turns')
      const [a, b] = p.workers
      assert.equal(pool.accountOf(a.codex), 'default')
      assert.equal(pool.accountOf(b.codex), 'work')
      const turns = [a.run.turn, b.run.turn]
      const [first, second] = p.tasks
      assert.deepEqual(
        p.tasks.map((task) => task.status),
        ['working', 'working'],
      )

      // Finish Work first. The message should subsequently start one new
      // Work turn without replacing either assignment's original result.
      checkerGate.resolve('Expiration verified.')
      await until(() => second.status === 'completed' && !b.run, 'Work assignment')
      assert.equal(first.status, 'working')
      assert.equal(a.run.turn, turns[0])
      writerGate.resolve(tool('relay_send', { to: 'Checker', kind: 'message', text: note }))
      await until(
        () => first.status === 'completed' && p.messages[0]?.state === 'acted' && !a.run && !b.run,
        'cross-account delivery and acknowledgment',
      )
      const [saved] = store.load()
      assert.deepEqual(
        saved.tasks.map((task) => [task.worker, task.status, task.result]),
        [
          [writer, 'completed', 'Guide complete.'],
          [checker, 'completed', 'Expiration verified.'],
        ],
      )
      assert.deepEqual(
        saved.tasks.map((task) =>
          task.attempts.map((run) => [run.turn, run.cwd, run.accountId ?? 'default']),
        ),
        [[[turns[0], cwd, 'default']], [[turns[1], cwd, 'work']]],
      )
      assert.equal(saved.messages.length, 1)
      const [message] = saved.messages
      assert.deepEqual(
        [message.from, message.to, message.state, message.result],
        [writer, checker, 'acted', ack],
      )
      assert.ok(!saved.issues.some((issue) => !issue.closed))
      async function results(worker, account) {
        const { thread } = await pool.forAccount(account).rpc('thread/read', {
          threadId: worker.codex,
          includeTurns: true,
        })
        assert.equal(thread.cwd, cwd)
        assert.ok(thread.path.startsWith(root + sep))
        assert.equal(thread.path.startsWith(home + sep), account === 'work')
        return thread.turns.map((turn) => turn.items.at(-1).text)
      }
      assert.deepEqual(await results(a, 'default'), ['Guide complete.'])
      assert.deepEqual(await results(b, 'work'), ['Expiration verified.', 'Follow-up complete.'])
      assert.equal(requests.length, 5)
    } finally {
      writerGate.resolve('Stopped.')
      checkerGate.resolve('Stopped.')
      const exits = [c, work].filter((client) => client.proc).map((client) => once(client.proc, 'exit'))
      pool.close()
      await Promise.all(exits)
    }
  },
)

test(
  'secondary discovery and import preserve history and send the first assignment to its original CLI',
  { timeout: 20000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, ({ input: items }) => {
      const last = items.findLast((item) => item.role === 'user').content[0].text
      if (last === 'Studio prompt') return 'Studio answer'
      assert.equal(last, 'Continue in Studio')
      assert.ok(JSON.stringify(items).includes('Studio answer'))
      return 'Follow-up checked.'
    })
    const home = join(root, 'studio-home')
    mkdirSync(home)
    copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
    const studio = new Codex({ home })
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: c },
      { id: 'work', name: 'Studio', client: studio },
    ])
    const cwd = temporaryRepository(t)
    const store = new Store(':memory:')
    t.after(() => store.close())
    store.save(makeProject('Import', cwd, 'main'))
    try {
      await pool.connect()
      const { thread } = await studio.rpc('thread/start', options(cwd))
      assert.equal(thread.modelProvider, 'relay_mock')
      const complete = new Set()
      studio.on('event', ({ method, params }) => {
        if (method === 'turn/completed') complete.add(params.turn.id)
      })
      const { turn } = await studio.rpc('turn/start', { threadId: thread.id, input: input('Studio prompt') })
      await until(() => complete.has(turn.id), 'original thread completed')
      const coordinator = new Coordinator(store, pool)
      const [p] = coordinator.projects
      const act = (type, data) => coordinator.action({ type, project: p.id, key: id(), ...data })
      const accountId = 'work'
      assert.deepEqual(await act('listThreads'), [])
      const primary = t.mock.method(c, 'rpc')
      const rows = await act('listThreads', { accountId })
      assert.equal(rows.length, 1)
      const threadId = rows[0].id
      assert.equal(pool.accountOf(threadId), accountId)
      const preview = await act('previewThread', { accountId, threadId })
      assert.equal(preview.turns[0].reply, 'Studio answer')
      assert.equal(p.workers.length, 0)
      const worker = await act('worker', {
        name: 'Existing',
        role: 'Developer',
        importId: threadId,
        accountId,
      })
      assert.equal(p.workers[0].accountId, accountId)
      assert.ok(JSON.stringify(p.workers[0].chat).includes('Studio answer'))
      assert.deepEqual(await act('listThreads', { accountId }), [])
      assert.equal(requests.length, 1)
      await act('task', { worker, title: 'Continue in Studio' })
      await until(() => !p.workers[0].run, 'imported assignment')
      assert.equal(p.tasks[0].status, 'completed', p.issues[0]?.reason)
      assert.equal(p.tasks[0].result, 'Follow-up checked.')
      assert.equal(requests.length, 2)
      assert.equal(primary.mock.calls.length, 0)
    } finally {
      const exits = [c, studio].filter((client) => client.proc).map((client) => once(client.proc, 'exit'))
      pool.close()
      await Promise.all(exits)
    }
  },
)
