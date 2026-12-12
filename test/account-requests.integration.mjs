import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex, input, options, toolResult, tools } from '../server/codex.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'two Codex servers can issue the same tool request ID and receive answers in reverse order',
  { timeout: 20000 },
  async (t) => {
    // Echo the tool output from the provider. Neither prompt identifies its
    // account, so each final reply proves which answer reached that server.
    const { c, root, threadId, requests } = await isolated(t, ({ input }) => {
      const result = input.findLast((item) => item.type === 'function_call_output')
      return result ? JSON.parse(result.output).team[0] : tool('relay_team', {})
    })
    const home = join(root, 'second-home')
    mkdirSync(home)
    copyFileSync(join(root, 'config.toml'), join(home, 'config.toml'))
    const work = new Codex({ home })
    const pool = new CodexPool([
      { id: 'default', name: 'Default', client: c },
      { id: 'work', name: 'Work', client: work },
    ])
    try {
      await pool.connect()
      const { thread } = await pool
        .forAccount('work')
        .rpc('thread/start', { ...options(root), dynamicTools: tools })
      assert.equal(thread.modelProvider, 'relay_mock')
      const teams = new Map([
        [threadId, 'Amber'],
        [thread.id, 'Cobalt'],
      ])
      const native = [],
        pending = [],
        completed = []
      for (const client of [c, work]) client.on('request', (packet) => native.push(packet.id))
      pool.on('request', (packet) => pending.push(packet))
      pool.on('event', ({ method, params }) => {
        if (method === 'turn/completed') completed.push(params.threadId)
      })
      await Promise.all(
        Array.from(teams.keys(), (threadId) =>
          pool.rpc('turn/start', { threadId, input: input('Which team?') }),
        ),
      )
      await until(() => pending.length === 2, 'both tool requests')
      assert.equal(native.length, 2)
      assert.equal(native[0], native[1])
      assert.notEqual(pending[0].id, pending[1].id)
      assert.deepEqual(new Set(pending.map((q) => q.params.threadId)), new Set(teams.keys()))
      assert.deepEqual(completed, [])
      for (const { id, params } of pending.toReversed()) {
        assert.equal(params.tool, 'relay_team')
        const label = teams.get(params.threadId)
        const count = completed.length + 1
        pool.answer(id, toolResult({ team: [label] }))
        await until(() => completed.length === count, 'completion for ' + label)
        assert.equal(completed.at(-1), params.threadId)
        const history = await pool.history(params.threadId)
        assert.equal(history.at(-1).items.at(-1).text, label)
      }
      assert.equal(requests.length, 4)
    } finally {
      // The loopback helper shuts down the default server and deletes both homes.
      if (work.proc) {
        const stopped = once(work.proc, 'exit')
        work.close()
        await stopped
      }
    }
  },
)
