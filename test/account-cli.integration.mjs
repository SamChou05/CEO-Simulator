// Installed CLI only. Both app-servers use independent temporary Codex homes
// and the same credential-free loopback Responses fixture.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join, sep } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex, input, options } from '../server/codex.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

async function stop(c) {
  if (!c.proc) return
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
}

function account(root, id, name) {
  const home = join(root, name + '-home')
  const cwd = join(root, name + '-checkout')
  mkdirSync(home)
  mkdirSync(cwd)
  copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd })
  return { id, name, cwd, home, client: new Codex({ home }) }
}

async function startThread(pool, { id, cwd }) {
  const { thread } = await pool.forAccount(id).rpc('thread/start', options(cwd))
  assert.equal(thread.modelProvider, 'relay_mock')
  assert.equal(thread.cwd, cwd)
  assert.equal(pool.accountOf(thread.id), id)
  return thread.id
}

async function startTurn(c, threadId, text) {
  const { turn } = await c.rpc('turn/start', { threadId, input: input(text) })
  return turn.id
}

async function checkDirectory(pool, { id, client, cwd, home }, threadId) {
  // Deliberately omit cwd. Two checkouts in one accidentally shared home
  // would otherwise look isolated even with an ignored constructor option.
  const query = {
    sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
    useStateDbOnly: true,
    limit: 100,
  }
  const { data } = await pool.forAccount(id).rpc('thread/list', query)
  assert.deepEqual(
    data.map((row) => [row.id, row.cwd]),
    [[threadId, cwd]],
  )
  const native = await client.rpc('thread/list', query)
  assert.equal(native.data.length, 1)
  assert.ok(native.data[0].path.startsWith(home + sep))
  return native.data[0].id
}

test(
  'two Codex homes isolate simultaneous turns, interruption and persisted history',
  { timeout: 25000 },
  async (t) => {
    const northGate = Promise.withResolvers()
    const southGate = Promise.withResolvers()
    const northPrompt = 'North private change'
    const southPrompt = 'South private review'
    const resumePrompt = 'North follow-up'
    const {
      root,
      c: bootstrap,
      requests,
    } = await isolated(t, (body) => {
      const prompt = body.input.findLast((item) => item.role === 'user')?.content[0]?.text
      const foreign = prompt === southPrompt ? northPrompt : southPrompt
      assert.ok(!JSON.stringify(body.input).includes(foreign), 'Another account’s prompt reached the model')
      if (prompt === northPrompt) return northGate.promise
      if (prompt === southPrompt) return southGate.promise
      assert.equal(prompt, resumePrompt)
      return 'North finished'
    })
    // Keep the helper's mock endpoint, sanitized environment and config, but
    // retire its default process before starting either configured account.
    await stop(bootstrap)
    const north = account(root, 'work', 'north')
    const south = account(root, 'default', 'south')
    const pool = new CodexPool([south, north])
    const completed = []
    pool.on('event', ({ method, params }) => {
      if (method === 'turn/completed')
        completed.push({ threadId: params.threadId, id: params.turn.id, status: params.turn.status })
    })
    const stopBoth = () => Promise.all([stop(north.client), stop(south.client)])
    try {
      await pool.connect()
      const [a, b] = await Promise.all([startThread(pool, north), startThread(pool, south)])
      assert.notEqual(north.client.proc.pid, south.client.proc.pid)
      assert.notEqual(a, b)
      const [first, second] = await Promise.all([
        startTurn(pool, a, northPrompt),
        startTurn(pool, b, southPrompt),
      ])
      await until(() => requests.length === 2, 'both pending model requests')
      assert.deepEqual(completed, [])
      await pool.rpc('turn/interrupt', { threadId: a, turnId: first })
      await until(() => completed.length, 'North interruption')
      assert.deepEqual(completed, [{ threadId: a, id: first, status: 'interrupted' }])
      southGate.resolve('South finished')
      await until(() => completed.length === 2, 'South completion')
      assert.deepEqual(completed[1], { threadId: b, id: second, status: 'completed' })

      northGate.resolve('Discarded North result')
      const third = await startTurn(pool, a, resumePrompt)
      await until(() => completed.length === 3, 'North follow-up')
      assert.deepEqual(completed[2], { threadId: a, id: third, status: 'completed' })
      assert.equal(requests.length, 3)

      // Read cold histories so loaded threads cannot hide a home mix-up.
      await stopBoth()
      await pool.connect()
      const nativeA = await checkDirectory(pool, north, a)
      const nativeB = await checkDirectory(pool, south, b)
      assert.notEqual(nativeA, a)
      assert.equal(nativeB, b)
      await assert.rejects(north.client.rpc('thread/read', { threadId: nativeB, includeTurns: true }))
      await assert.rejects(south.client.rpc('thread/read', { threadId: nativeA, includeTurns: true }))
      await assert.rejects(pool.forAccount(south.id).history(a))
      await assert.rejects(pool.forAccount(north.id).history(b))
      const [left, right] = await Promise.all([pool.history(a), pool.history(b)])
      assert.deepEqual(
        left.map((turn) => turn.id),
        [first, third],
      )
      assert.deepEqual(
        right.map((turn) => turn.id),
        [second],
      )
      assert.equal(left.at(-1).items.at(-1).text, 'North finished')
      assert.equal(right.at(-1).items.at(-1).text, 'South finished')
      assert.doesNotMatch(JSON.stringify(left), /South private review|South finished|Discarded North result/)
      assert.doesNotMatch(JSON.stringify(right), /North private change|North follow-up|North finished/)
      assert.equal(requests.length, 3)
    } finally {
      northGate.resolve('Discarded North result')
      southGate.resolve('South finished')
      await stopBoth()
    }
  },
)
