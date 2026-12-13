import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { newTask } from '../server/assignments.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { ClaudeClient } from '../server/providers/claude/client.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { claudeFixture } from './helpers/claude-cli.mjs'
import { until } from './helpers/codex-loopback.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const accountId = 'claude_demo'
const selection = { model: 'claude-sonnet-4-6', effort: 'medium' }

// A recycled account could accept a colliding native ID. Do not rely on
// the provider rejecting it to keep the saved assignment out of Codex.
class FakeCodex extends EventEmitter {
  online = true
  signedIn = true
  calls = []
  async rpc(method, params) {
    this.calls.push({ method, params })
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: params.threadId ?? id(), status: { type: 'idle' } } }
    if (method === 'turn/start') return { turn: { id: id(), status: 'inProgress' } }
    return {}
  }
  close() {}
}

function accounts(client) {
  const primary = new FakeCodex()
  const entries = [{ id: 'default', name: 'Default', client: primary }]
  if (client) entries.push({ id: accountId, name: 'Additional', client })
  return { pool: new CodexPool(entries), primary }
}

async function seed(path, root, config) {
  const db = new Store(path)
  const client = new ClaudeClient(config)
  const { pool } = accounts(client)
  try {
    await pool.connect()
    const { thread } = await pool.forAccount(accountId).rpc('thread/start', { cwd: config.workspace })
    const p = makeProject('Restart', root, 'main')
    const analyst = {
      id: id(),
      name: 'Analyst',
      role: 'Explain',
      chat: [],
      provider: 'claude',
      accountId,
      codex: thread.id,
      receiveDelegation: false,
      ...selection,
    }
    const writer = { id: id(), name: 'Writer', role: 'Docs', chat: [] }
    p.workers.push(analyst, writer)
    p.tasks.push(
      newTask(p, analyst, { title: 'Only for Claude' }),
      newTask(p, writer, { title: 'Default control' }),
    )
    db.save(p)
    return thread.id
  } finally {
    pool.close()
    await client.close()
    db.close()
  }
}

for (const replacement of ['fresh Claude', 'missing account', 'recycled Codex']) {
  test('restart cannot transfer a saved Claude handle to ' + replacement, async (t) => {
    const { executable, home, cwd, calls } = claudeFixture(t)
    const root = temporaryRepository(t)
    const path = join(root, '.git', 'restart.sqlite')
    const config = { executable, home, workspace: cwd, selection }
    const handle = await seed(path, root, config)
    const db = new Store(path)
    const client =
      replacement === 'fresh Claude'
        ? new ClaudeClient(config)
        : replacement === 'recycled Codex'
          ? new FakeCodex()
          : undefined
    const rpc = client && t.mock.method(client, 'rpc')
    const { pool, primary } = accounts(client)
    try {
      await pool.connect()
      if (client) assert.ok(pool.forAccount(accountId).signedIn)
      const c = new Coordinator(db, pool, undefined, {
        observeCheckout: () => ({ dirty: false, branch: 'main' }),
      })
      const [p] = c.projects
      const [analyst, writer] = p.workers
      const [task, control] = p.tasks
      assert.equal(pool.accountOf(handle), accountId)
      c.pump(p)
      await until(() => writer.run?.turn, 'Default control started')
      assert.equal(writer.run.task, control.id)
      client?.emit('ready')
      primary.emit('ready')
      await flush()
      assert.deepEqual(rpc?.mock.calls.map(({ arguments: [method] }) => method) ?? [], [])
      assert.deepEqual(calls(), [])
      assert.deepEqual(
        primary.calls.filter((x) => x.method === 'turn/start').map((x) => x.params.threadId),
        [writer.codex],
      )
      assert.equal(primary.calls.filter((x) => x.method === 'thread/start').length, 1)
      assert.ok(!primary.calls.some((x) => x.method === 'thread/resume'))
      assert.ok(!analyst.run)
      assert.ok(!task.attempts?.some((a) => a.turn))
      assert.equal(task.status, 'interrupted')
      assert.equal(analyst.codex, handle)
      const [saved] = db.load()
      assert.equal(saved.workers[0].codex, handle)
      assert.deepEqual(Object.keys(saved.usage.roots), ['task:' + control.id])
    } finally {
      pool.close()
      await client?.close()
      db.close()
    }
  })
}

test('a saved unused Claude worker cannot pass instructions to a replacement connection', async (t) => {
  const { executable, home, cwd, calls } = claudeFixture(t)
  const root = temporaryRepository(t)
  const db = new Store(join(root, '.git', 'never-used.sqlite'))
  const p = makeProject('Unused', root, 'main')
  const worker = {
    id: id(),
    provider: 'claude',
    accountId,
    name: 'Analyst',
    role: 'Summarize',
    instructions: 'PRIVATE',
    receiveDelegation: false,
    chat: [],
    lead: false,
    ...selection,
  }
  p.workers.push(worker)
  db.save(p)
  const client = new ClaudeClient({ executable, home, workspace: cwd, selection })
  const rpc = t.mock.method(client, 'rpc')
  const { pool } = accounts(client)
  try {
    await pool.connect()
    const c = new Coordinator(db, pool)
    await assert.rejects(
      c.action({ type: 'task', key: id(), project: p.id, worker: worker.id, title: 'New assignment' }),
      /fresh worker/,
    )
    assert.equal(rpc.mock.calls.length, 0)
    assert.deepEqual(calls(), [])
    assert.equal(db.load()[0].tasks.length, 0)
  } finally {
    pool.close()
    await client.close()
    db.close()
  }
})
